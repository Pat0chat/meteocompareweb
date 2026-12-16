#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <LittleFS.h>
#include "offline-policy.h"
#include <SPI.h>
#include <GxEPD2_BW.h>
#include <esp_sleep.h>
#include <driver/rtc_io.h>
#include <mbedtls/sha256.h>
#include <mbedtls/version.h>
#include <time.h>
#include "trust_roots.h"
#if __has_include("config.h")
#include "config.h"
#else
#include "config.example.h"
#endif
#ifndef MCX_EXTRA_CA
#define MCX_EXTRA_CA ""
#endif
// Seeed Studio E1001, UC8179 / GDEY075T7, official SPI pinout.
static SPIClass epdSPI(HSPI);
static GxEPD2_BW<GxEPD2_750_GDEY075T7, 160> display(GxEPD2_750_GDEY075T7(10,11,12,13));
static constexpr size_t FRAME_BYTES=48000;
static uint8_t frame[FRAME_BYTES];
RTC_DATA_ATTR static char previousETag[67] = "";
RTC_DATA_ATTR static uint32_t refreshMinutes = 30;
RTC_DATA_ATTR static int64_t syncDeadline=0;
static bool wifiStarted=false;
static bool fsReady=false;
// Physical buttons: left KEY2/GPIO5, middle KEY1/GPIO4, green/right KEY0/GPIO3.
static constexpr int KEY_LEFT=5,KEY_HOME=4,KEY_RIGHT=3;
static const int BUTTON_PINS[]={KEY_LEFT,KEY_HOME,KEY_RIGHT};
static const char* const PAGES[]={"home","temperature","rain-wind","agreement","vigilance"};
static constexpr uint8_t PAGE_COUNT=sizeof(PAGES)/sizeof(PAGES[0]);
RTC_DATA_ATTR static uint8_t displayedPage=0;
static uint8_t requestedPage=0;
static constexpr size_t DIGEST_BYTES=32,MANIFEST_BYTES=PAGE_COUNT*DIGEST_BYTES;
static constexpr size_t BUNDLE_BYTES=MANIFEST_BYTES+PAGE_COUNT*FRAME_BYTES;
static constexpr size_t CACHE_HEADER_BYTES=DIGEST_BYTES*2+MANIFEST_BYTES;
static constexpr size_t CACHE_BYTES=CACHE_HEADER_BYTES+PAGE_COUNT*FRAME_BYTES;
static const char* CACHE_PATH="/mcx-pages-v1.bin";
static const char* STAGE_PATH="/mcx-pages-v1.tmp";
static uint8_t identity[DIGEST_BYTES];
static uint8_t manifest[MANIFEST_BYTES];
static uint8_t manifestHash[DIGEST_BYTES];
static void readNavigation(){
  if(displayedPage>=PAGE_COUNT){displayedPage=0;previousETag[0]='\0';}
  requestedPage=displayedPage;
  const uint64_t wake=esp_sleep_get_wakeup_cause()==ESP_SLEEP_WAKEUP_EXT1?esp_sleep_get_ext1_wakeup_status():0;
  for(int pin:BUTTON_PINS){rtc_gpio_deinit((gpio_num_t)pin);pinMode(pin,INPUT_PULLUP);}
  if(wake&(1ULL<<KEY_HOME))requestedPage=0;
  else if(wake&(1ULL<<KEY_LEFT))requestedPage=(displayedPage+PAGE_COUNT-1)%PAGE_COUNT;
  else if(wake&(1ULL<<KEY_RIGHT))requestedPage=(displayedPage+1)%PAGE_COUNT;
}
static void enableNavigationWake(){
  // Wait briefly for release. Exclude a stuck/held button from this sleep to avoid a reboot loop.
  const uint32_t start=millis();while((digitalRead(KEY_LEFT)==LOW||digitalRead(KEY_HOME)==LOW||digitalRead(KEY_RIGHT)==LOW)&&millis()-start<1800)delay(20);
  uint64_t mask=0;for(int pin:BUTTON_PINS)if(digitalRead(pin)==HIGH){mask|=1ULL<<pin;rtc_gpio_pullup_en((gpio_num_t)pin);rtc_gpio_pulldown_dis((gpio_num_t)pin);}
  if(mask){const esp_err_t err=esp_sleep_enable_ext1_wakeup(mask,ESP_EXT1_WAKEUP_ANY_LOW);if(err!=ESP_OK)Serial.printf("Button wake error: %d\n",err);}
}

static String trustedRoots;
static String endpoint(const char* resource){return String(MCX_BASE_URL)+"/_mcx/display/"+MCX_DISPLAY_ID+"/"+resource;}
static void sleepNow(){if(wifiStarted){WiFi.disconnect(true);WiFi.mode(WIFI_OFF);}if(fsReady)LittleFS.end();enableNavigationWake();const uint64_t us=mcx::sleepMicros(time(nullptr),syncDeadline,refreshMinutes);Serial.printf("Next sync in %lu s\n",(unsigned long)(us/1000000ULL));Serial.flush();esp_sleep_enable_timer_wakeup(us);esp_deep_sleep_start();}
static bool connectNetwork(){wifiStarted=true;WiFi.mode(WIFI_STA);WiFi.begin(MCX_WIFI_SSID,MCX_WIFI_PASSWORD);const uint32_t start=millis();while(WiFi.status()!=WL_CONNECTED&&millis()-start<20000)delay(250);if(WiFi.status()!=WL_CONNECTED)return false;if(time(nullptr)<1700000000)configTime(0,0,"pool.ntp.org","time.cloudflare.com");const uint32_t clockStart=millis();while(time(nullptr)<1700000000&&millis()-clockStart<15000)delay(250);return time(nullptr)>=1700000000;}
static bool beginRequest(HTTPClient &http,WiFiClientSecure &client,const char* resource){client.setCACert(trustedRoots.c_str());http.setConnectTimeout(12000);http.setTimeout(15000);http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);http.useHTTP10(true);if(!http.begin(client,endpoint(resource)))return false;http.addHeader("Authorization",String("Bearer ")+MCX_DISPLAY_TOKEN);http.addHeader("Accept-Encoding","identity");return true;}
static void updateInterval(HTTPClient &http){long m=http.header("x-mcx-refresh-minutes").toInt();if(m==30||m==60||m==120||m==180||m==360)refreshMinutes=(uint32_t)m;}
static bool digest(const uint8_t* data,size_t n,uint8_t* output){
#if MBEDTLS_VERSION_MAJOR >= 3
  return mbedtls_sha256(data,n,output,0)==0;
#else
  return mbedtls_sha256_ret(data,n,output,0)==0;
#endif
}
static String digestTag(const uint8_t* d){char tag[67];tag[0]='"';for(size_t i=0;i<DIGEST_BYTES;i++)snprintf(tag+1+2*i,3,"%02x",d[i]);tag[65]='"';tag[66]='\0';return String(tag);}
static bool verifyBytes(const uint8_t* data,size_t n,const uint8_t* expected){uint8_t result[DIGEST_BYTES];return digest(data,n,result)&&memcmp(result,expected,DIGEST_BYTES)==0;}
static bool readHeader(File& file){uint8_t storedIdentity[DIGEST_BYTES];return file&&file.size()==CACHE_BYTES&&file.read(storedIdentity,DIGEST_BYTES)==DIGEST_BYTES&&memcmp(storedIdentity,identity,DIGEST_BYTES)==0&&file.read(manifestHash,DIGEST_BYTES)==DIGEST_BYTES&&file.read(manifest,MANIFEST_BYTES)==MANIFEST_BYTES&&verifyBytes(manifest,MANIFEST_BYTES,manifestHash);}
static bool readPage(File& file,uint8_t page){return page<PAGE_COUNT&&file.seek(CACHE_HEADER_BYTES+size_t(page)*FRAME_BYTES)&&file.read(frame,FRAME_BYTES)==FRAME_BYTES&&verifyBytes(frame,FRAME_BYTES,manifest+page*DIGEST_BYTES);}
static bool validateCache(const char* path){File file=LittleFS.open(path,FILE_READ);if(!readHeader(file))return false;for(uint8_t page=0;page<PAGE_COUNT;page++)if(!readPage(file,page))return false;return true;}
static void drawFrame(){pinMode(12,OUTPUT);pinMode(11,OUTPUT);pinMode(10,OUTPUT);epdSPI.begin(7,-1,9,-1);display.epd2.selectSPI(epdSPI,SPISettings(2000000,MSBFIRST,SPI_MODE0));display.init(0);display.setRotation(0);display.setFullWindow(); // Native 1=white, 0=black, MSB first. Direct write avoids additional bitmap decoding.
  display.epd2.writeImage(frame,0,0,800,480,false,false,false);display.epd2.refresh(false);display.hibernate();epdSPI.end();}
// Navigation reads one verified page from flash, never initializes Wi-Fi.
static bool showCachedPage(uint8_t page){if(!fsReady)return false;File file=LittleFS.open(CACHE_PATH,FILE_READ);if(!readHeader(file)||!readPage(file,page))return false;file.close();const String tag=digestTag(manifest+page*DIGEST_BYTES);if(page!=displayedPage||tag!=previousETag){drawFrame();displayedPage=page;tag.toCharArray(previousETag,sizeof(previousETag));}return true;}
static const char* downloadBundle(){
  if(!fsReady)return "error";
  // Validate all cached bytes before claiming a conditional request is safe.
  const String oldTag=validateCache(CACHE_PATH)?digestTag(manifestHash):String();
  WiFiClientSecure client;HTTPClient http;if(!beginRequest(http,client,"bundle.bin"))return "error";
  const char* keys[]={"ETag","x-mcx-refresh-minutes","x-mcx-bundle-version"};http.collectHeaders(keys,3);
  if(oldTag.length())http.addHeader("If-None-Match",oldTag);
  const int status=http.GET();updateInterval(http);
  if(status==304){http.end();return oldTag.length()?"unchanged":"error";}
  if(status==409){http.end();return "disabled";}if(status==503){http.end();return "no-frame";}
  if(status!=200||http.header("x-mcx-bundle-version")!="1"||http.getSize()!=int(BUNDLE_BYTES)){Serial.printf("Bundle HTTP/format %d\n",status);http.end();return "error";}
  const String etag=http.header("ETag");auto& stream=http.getStream();
  if(stream.readBytes(manifest,MANIFEST_BYTES)!=MANIFEST_BYTES||!digest(manifest,MANIFEST_BYTES,manifestHash)||etag!=digestTag(manifestHash)){http.end();return "error";}
  // Leave the active cache untouched until the entire new snapshot is validated.
  LittleFS.remove(STAGE_PATH);File stage=LittleFS.open(STAGE_PATH,FILE_WRITE);
  bool ok=stage&&stage.write(identity,DIGEST_BYTES)==DIGEST_BYTES&&stage.write(manifestHash,DIGEST_BYTES)==DIGEST_BYTES&&stage.write(manifest,MANIFEST_BYTES)==MANIFEST_BYTES;
  for(uint8_t page=0;ok&&page<PAGE_COUNT;page++)ok=stream.readBytes(frame,FRAME_BYTES)==FRAME_BYTES&&verifyBytes(frame,FRAME_BYTES,manifest+page*DIGEST_BYTES)&&stage.write(frame,FRAME_BYTES)==FRAME_BYTES;
  if(stage){stage.flush();stage.close();}http.end();
  // LittleFS rename is atomic, including replacing an existing regular file.
  if(!ok||!validateCache(STAGE_PATH)||!LittleFS.rename(STAGE_PATH,CACHE_PATH)){LittleFS.remove(STAGE_PATH);return "error";}
  return "displayed";
}
static int batteryMv(){pinMode(21,OUTPUT);digitalWrite(21,HIGH);analogReadResolution(12);analogSetPinAttenuation(1,ADC_11db);delay(10);uint32_t total=0;for(int i=0;i<8;i++){total+=analogReadMilliVolts(1);delay(2);}digitalWrite(21,LOW);return (total*2)/8;}
static void heartbeat(const char* result){WiFiClientSecure client;HTTPClient http;if(!beginRequest(http,client,"heartbeat"))return;const char* keys[]={"x-mcx-refresh-minutes"};http.collectHeaders(keys,1);http.addHeader("Content-Type","application/json");String payload=String("{\"batteryMv\":")+batteryMv()+",\"rssi\":"+WiFi.RSSI()+",\"firmware\":\"1.2.0\",\"page\":\""+PAGES[displayedPage]+"\",\"result\":\""+result+"\"}";int status=http.POST(payload);updateInterval(http);Serial.printf("Heartbeat HTTP %d (%s)\n",status,result);http.end();}
void setup(){
  Serial.begin(115200);readNavigation();
  if(!String(MCX_BASE_URL).startsWith("https://")||strlen(MCX_DISPLAY_TOKEN)!=64){Serial.println("Configure src/config.h (HTTPS URL and display token)");syncDeadline=mcx::nextDeadline(time(nullptr),refreshMinutes);sleepNow();return;}
  // The cache belongs to this specific server/device/token combination.
  const String scope=String(MCX_BASE_URL)+"|"+MCX_DISPLAY_ID+"|"+MCX_DISPLAY_TOKEN;
  if(!digest(reinterpret_cast<const uint8_t*>(scope.c_str()),scope.length(),identity)){syncDeadline=mcx::nextDeadline(time(nullptr),refreshMinutes);sleepNow();return;}
  // The standard board filesystem partition is dedicated to this firmware's cache.
  // Never auto-format after deep sleep; initialization is permitted only on cold boot.
  const auto wake=esp_sleep_get_wakeup_cause();
  fsReady=LittleFS.begin(wake==ESP_SLEEP_WAKEUP_UNDEFINED);
  if(!fsReady)Serial.println("Cache mount failed");
  const bool buttonWake=wake==ESP_SLEEP_WAKEUP_EXT1;
  if(!mcx::syncDue(buttonWake,time(nullptr),syncDeadline)){
    if(!showCachedPage(requestedPage))Serial.println("Cached page unavailable; wait for scheduled sync");
    sleepNow();return;
  }
  trustedRoots=String(MCX_TRUST_ROOTS)+MCX_EXTRA_CA;
  const bool online=fsReady&&connectNetwork();const char* result=online?downloadBundle():"error";
  // A failed download never removes the previous verified snapshot.
  const bool shown=showCachedPage(requestedPage);
  if(online){if(!shown&&strcmp(result,"disabled")!=0&&strcmp(result,"no-frame")!=0)result="error";heartbeat(result);}
  syncDeadline=mcx::nextDeadline(time(nullptr),refreshMinutes);sleepNow();
}
void loop(){}
