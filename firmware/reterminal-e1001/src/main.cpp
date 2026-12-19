#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <LittleFS.h>
#include "offline-policy.h"
#include "navigation.h"
#include "bundle-assembler.h"
#include "monitor-ui.h"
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
static constexpr int KEY_LEFT=5,KEY_NEXT=4,KEY_MONITOR=3;
static const int BUTTON_PINS[]={KEY_LEFT,KEY_NEXT,KEY_MONITOR};
static const char* const PAGES[]={"home","temperature","rain-wind","agreement","vigilance"};
static constexpr uint8_t PAGE_COUNT=sizeof(PAGES)/sizeof(PAGES[0]);
RTC_DATA_ATTR static uint8_t displayedPage=0;
static_assert(PAGE_COUNT==mcx::WEATHER_PAGES,"Page count must match navigation");
RTC_DATA_ATTR static mcx::Navigation nav={0,false};
RTC_DATA_ATTR static mcx::MonitorState diagnostics={};
static int measuredBattery=0;
static constexpr size_t DIGEST_BYTES=32,MANIFEST_BYTES=PAGE_COUNT*DIGEST_BYTES;
static constexpr size_t BUNDLE_BYTES=MANIFEST_BYTES+PAGE_COUNT*FRAME_BYTES;
static_assert(BUNDLE_BYTES==mcx::BundleAssembler::TotalBytes&&MANIFEST_BYTES==mcx::BundleAssembler::ManifestBytes&&FRAME_BYTES==mcx::BundleAssembler::FrameBytes,"Bundle v1 sizes must agree");
static constexpr size_t CACHE_HEADER_BYTES=DIGEST_BYTES*2+MANIFEST_BYTES;
static constexpr size_t CACHE_BYTES=CACHE_HEADER_BYTES+PAGE_COUNT*FRAME_BYTES;
static const char* CACHE_PATH="/mcx-pages-v1.bin";
static const char* STAGE_PATH="/mcx-pages-v1.tmp";
static uint8_t identity[DIGEST_BYTES];
static uint8_t manifest[MANIFEST_BYTES];
static uint8_t manifestHash[DIGEST_BYTES];
static void readNavigation(){
  if(displayedPage>=PAGE_COUNT){displayedPage=0;previousETag[0]='\0';}
  const uint64_t wake=esp_sleep_get_wakeup_cause()==ESP_SLEEP_WAKEUP_EXT1?esp_sleep_get_ext1_wakeup_status():0;
  for(int pin:BUTTON_PINS){rtc_gpio_deinit((gpio_num_t)pin);pinMode(pin,INPUT_PULLUP);}
  auto button=mcx::Button::None;
  if(wake&(1ULL<<KEY_MONITOR))button=mcx::Button::Monitor;
  else if(wake&(1ULL<<KEY_LEFT))button=mcx::Button::Previous;
  else if(wake&(1ULL<<KEY_NEXT))button=mcx::Button::Next;
  nav=mcx::navigate(nav,button);
}
static void enableNavigationWake(){
  // Wait briefly for release. Exclude a stuck/held button from this sleep to avoid a reboot loop.
  const uint32_t start=millis();while((digitalRead(KEY_LEFT)==LOW||digitalRead(KEY_NEXT)==LOW||digitalRead(KEY_MONITOR)==LOW)&&millis()-start<1800)delay(20);
  uint64_t mask=0;for(int pin:BUTTON_PINS)if(digitalRead(pin)==HIGH){mask|=1ULL<<pin;rtc_gpio_pullup_en((gpio_num_t)pin);rtc_gpio_pulldown_dis((gpio_num_t)pin);}
  if(mask){const esp_err_t err=esp_sleep_enable_ext1_wakeup(mask,ESP_EXT1_WAKEUP_ANY_LOW);if(err!=ESP_OK)Serial0.printf("Button wake error: %d\n",err);}
}

static String trustedRoots;
static String endpoint(const char* resource){return String(MCX_BASE_URL)+"/_mcx/display/"+MCX_DISPLAY_ID+"/"+resource;}
static void stopNetwork(){if(wifiStarted){WiFi.disconnect(true);WiFi.mode(WIFI_OFF);wifiStarted=false;}}
static void sleepNow(){stopNetwork();if(fsReady)LittleFS.end();enableNavigationWake();const uint64_t us=mcx::sleepMicros(time(nullptr),syncDeadline,refreshMinutes);Serial0.printf("Next sync in %lu s\n",(unsigned long)(us/1000000ULL));Serial0.flush();esp_sleep_enable_timer_wakeup(us);esp_deep_sleep_start();}
static void errorText(const char* message){snprintf(diagnostics.error,sizeof diagnostics.error,"%s",message);Serial0.println(message);}
static bool connectNetwork(){
  wifiStarted=true;diagnostics.wifiAttempted=true;WiFi.mode(WIFI_STA);WiFi.begin(MCX_WIFI_SSID,MCX_WIFI_PASSWORD);
  const uint32_t start=millis();while(WiFi.status()!=WL_CONNECTED&&millis()-start<20000)delay(250);
  diagnostics.wifiConnected=WiFi.status()==WL_CONNECTED;
  if(!diagnostics.wifiConnected){errorText("Connexion Wi-Fi impossible");return false;}
  diagnostics.rssi=WiFi.RSSI();
  if(time(nullptr)<1700000000)configTime(0,0,"pool.ntp.org","time.cloudflare.com");
  const uint32_t clockStart=millis();while(time(nullptr)<1700000000&&millis()-clockStart<15000)delay(250);
  if(time(nullptr)<1700000000){errorText("Horloge NTP indisponible");return false;}
  return true;
}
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
static bool showCachedPage(uint8_t page){if(!fsReady)return false;File file=LittleFS.open(CACHE_PATH,FILE_READ);if(!readHeader(file)||!readPage(file,page))return false;file.close();const String tag=digestTag(manifest+page*DIGEST_BYTES);if(page!=displayedPage||tag!=previousETag){Serial0.println("Refreshing e-paper");drawFrame();Serial0.println("E-paper refresh complete");displayedPage=page;tag.toCharArray(previousETag,sizeof(previousETag));}return true;}
// HTTPClient decodes HTTP framing (including chunked transfer). The sink assembles
// arbitrarily fragmented data, validates each complete segment and writes only the
// staging file. It never trusts a size header as proof of a complete transfer.
class BundleSink : public Stream {
  File& file;
  const String& etag;
  mcx::BundleAssembler assembler{manifest,frame};
  bool reject(const char* message){errorText(message);return false;}
  bool commit(unsigned part){
    if(part==0){
      if(!digest(manifest,MANIFEST_BYTES,manifestHash)||etag!=digestTag(manifestHash))return reject("Empreinte du manifeste incorrecte");
      if(file.write(identity,DIGEST_BYTES)!=DIGEST_BYTES||file.write(manifestHash,DIGEST_BYTES)!=DIGEST_BYTES||file.write(manifest,MANIFEST_BYTES)!=MANIFEST_BYTES)return reject("Écriture LittleFS : manifeste");
      Serial0.println("Manifest SHA-256 OK");return true;
    }
    const unsigned page=part-1;
    if(!verifyBytes(frame,FRAME_BYTES,manifest+page*DIGEST_BYTES)){char b[64];snprintf(b,sizeof b,"Empreinte incorrecte : page %u",page+1);return reject(b);}
    if(file.write(frame,FRAME_BYTES)!=FRAME_BYTES)return reject("Écriture LittleFS : page");
    Serial0.printf("Page %s: 48000 bytes, SHA-256 OK\n",PAGES[page]);return true;
  }
public:
  BundleSink(File& f,const String& tag):file(f),etag(tag){}
  int available() override{return 0;}
  int read() override{return -1;}
  int peek() override{return -1;}
  void flush() override{}
  size_t write(uint8_t b) override{return write(&b,1);}
  size_t write(const uint8_t* data,size_t n) override{
    const size_t accepted=assembler.consume(data,n,[this](unsigned part){return commit(part);});
    diagnostics.received=assembler.received();
    if(assembler.failed()){if(!diagnostics.error[0])errorText("Paquet trop long");setWriteError();}
    return accepted;
  }
  bool complete()const{return assembler.complete();}

};
static void weatherMetadata(HTTPClient& http){
  const String stamp=http.header("x-mcx-weather-at");
  diagnostics.weatherAt[0]=0;
  if(stamp.length()>=16&&stamp.charAt(4)=='-'&&stamp.charAt(7)=='-'&&stamp.charAt(10)=='T'){
    snprintf(diagnostics.weatherAt,sizeof diagnostics.weatherAt,"%.16s",stamp.c_str());diagnostics.weatherAt[10]=' ';
  }
  diagnostics.workerError=http.header("x-mcx-weather-error")=="1";
}
static const char* downloadBundle(){
  if(!fsReady){errorText("LittleFS indisponible");return "error";}
  const String oldTag=validateCache(CACHE_PATH)?digestTag(manifestHash):String();
  WiFiClientSecure client;HTTPClient http;
  if(!beginRequest(http,client,"bundle.bin")){errorText("Impossible de préparer la requête HTTPS");return "error";}
  const char* keys[]={"ETag","x-mcx-refresh-minutes","x-mcx-bundle-version","Content-Encoding","Transfer-Encoding","x-mcx-weather-at","x-mcx-weather-error"};
  http.collectHeaders(keys,sizeof(keys)/sizeof(keys[0]));
  if(oldTag.length())http.addHeader("If-None-Match",oldTag);
  const int status=http.GET();diagnostics.bundleHttp=status;updateInterval(http);
  Serial0.printf("Bundle HTTP %d; length %d; version %s; encoding %s; transfer %s\n",status,http.getSize(),http.header("x-mcx-bundle-version").c_str(),http.header("Content-Encoding").c_str(),http.header("Transfer-Encoding").c_str());
  if(status==304){
    const String tag=http.header("ETag");
    const bool ok=oldTag.length()&&(!tag.length()||tag==oldTag);
    if(ok)weatherMetadata(http);else errorText("HTTP 304 sans cache valide");
    http.end();return ok?"unchanged":"error";
  }
  if(status==409){errorText("Écran désactivé dans l'administration");http.end();return "disabled";}
  if(status==503){errorText("Aucune image disponible côté Worker");http.end();return "no-frame";}
  if(status!=200){char b[64];snprintf(b,sizeof b,"Requête paquet : HTTP %d",status);errorText(b);http.end();return "error";}
  const String encoding=http.header("Content-Encoding");
  if(http.header("x-mcx-bundle-version")!="1"||(http.getSize()>=0&&http.getSize()!=int(BUNDLE_BYTES))||(encoding.length()&&encoding!="identity")){
    errorText("Format, taille ou encodage du paquet incorrect");http.end();return "error";
  }
  const String etag=http.header("ETag");
  LittleFS.remove(STAGE_PATH);File stage=LittleFS.open(STAGE_PATH,FILE_WRITE);
  if(!stage){errorText("Création du cache temporaire impossible");http.end();return "error";}
  BundleSink sink(stage,etag);
  const int length=http.writeToStream(&sink);
  const bool complete=sink.complete()&&length==int(BUNDLE_BYTES);
  Serial0.printf("Bundle stream: %d; received %lu / %lu\n",length,(unsigned long)diagnostics.received,(unsigned long)BUNDLE_BYTES);
  stage.flush();stage.close();
  if(!complete){
    if(!diagnostics.error[0])errorText("Paquet incomplet ou délai de réception dépassé");
    http.end();LittleFS.remove(STAGE_PATH);return "error";
  }
  if(!validateCache(STAGE_PATH)||!LittleFS.rename(STAGE_PATH,CACHE_PATH)){
    errorText("Vérification ou renommage du cache impossible");http.end();LittleFS.remove(STAGE_PATH);return "error";
  }
  weatherMetadata(http);http.end();return "displayed";
}
static int batteryMv(){
  pinMode(21,OUTPUT);digitalWrite(21,HIGH);analogReadResolution(12);analogSetAttenuation(ADC_11db);delay(10);
  uint32_t total=0;for(int i=0;i<8;i++){total+=analogReadMilliVolts(1);delay(2);}digitalWrite(21,LOW);
  const int mv=(total*2)/8;Serial0.printf("Battery: %d mV\n",mv);return mv;
}
static void heartbeat(const char* result){
  WiFiClientSecure client;HTTPClient http;
  if(!beginRequest(http,client,"heartbeat")){diagnostics.heartbeatHttp=-1;if(!diagnostics.error[0])errorText("Préparation du heartbeat impossible");return;}
  const char* keys[]={"x-mcx-refresh-minutes"};http.collectHeaders(keys,1);http.addHeader("Content-Type","application/json");
  // Only the five weather page IDs are sent to the existing server contract.
  String payload=String("{\"batteryMv\":")+measuredBattery+",\"rssi\":"+diagnostics.rssi+",\"firmware\":\""+mcx::FIRMWARE+"\",\"page\":\""+PAGES[nav.weatherPage]+"\",\"result\":\""+result+"\"}";
  const int status=http.POST(payload);diagnostics.heartbeatHttp=status;updateInterval(http);
  if(status!=200&&!diagnostics.error[0]){char b[64];snprintf(b,sizeof b,"Heartbeat : HTTP %d",status);errorText(b);}
  Serial0.printf("Heartbeat HTTP %d (%s)\n",status,result);http.end();
}
static uint8_t verifiedPageCount(){
  if(!fsReady)return 0;
  File f=LittleFS.open(CACHE_PATH,FILE_READ);if(!readHeader(f))return 0;
  uint8_t count=0;for(uint8_t page=0;page<PAGE_COUNT;page++)if(readPage(f,page))count++;
  return count;
}
static void showMonitor(){
  // Wi-Fi is always off before local monitoring. No HTTP, flash writes or extra wake-ups.
  if(!measuredBattery)measuredBattery=batteryMv();
  const mcx::MonitorView view={diagnostics,measuredBattery,fsReady,verifiedPageCount(),
    fsReady?uint32_t(LittleFS.usedBytes()):0U,fsReady?uint32_t(LittleFS.totalBytes()):0U,
    refreshMinutes,mcx::sleepMicros(time(nullptr),syncDeadline,refreshMinutes)/1000000ULL};
  mcx::renderMonitor(frame,view);drawFrame();previousETag[0]='\0';
  Serial0.println("Local monitoring screen refreshed");
}
static void showSelectedPage(){
  if(!nav.monitor){
    if(showCachedPage(nav.weatherPage))return;
    Serial0.println("Cached page unavailable; showing diagnostics");nav.monitor=true;
  }
  showMonitor();
}
static void finishWithError(const char* error){
  diagnostics.result=mcx::Sync::Error;errorText(error);
  if(mcx::syncDue(esp_sleep_get_wakeup_cause()==ESP_SLEEP_WAKEUP_EXT1,time(nullptr),syncDeadline)){diagnostics.attemptedAt=time(nullptr);syncDeadline=mcx::nextDeadline(time(nullptr),refreshMinutes);}
  nav.monitor=true;showMonitor();sleepNow();
}
void setup(){
  Serial0.begin(115200,SERIAL_8N1,44,43);
  Serial0.printf("MeteoCompare Display %s\n",mcx::FIRMWARE);
  readNavigation();const auto wake=esp_sleep_get_wakeup_cause();
  Serial0.printf("Wake reason %d, requested page: %s\n",int(wake),nav.monitor?"monitor":PAGES[nav.weatherPage]);
  if(!String(MCX_BASE_URL).startsWith("https://")||strlen(MCX_DISPLAY_TOKEN)!=64){finishWithError("Configuration HTTPS ou jeton invalide");return;}
  const String scope=String(MCX_BASE_URL)+"|"+MCX_DISPLAY_ID+"|"+MCX_DISPLAY_TOKEN;
  if(!digest(reinterpret_cast<const uint8_t*>(scope.c_str()),scope.length(),identity)){finishWithError("Identité du cache invalide");return;}
  fsReady=LittleFS.begin(wake==ESP_SLEEP_WAKEUP_UNDEFINED);Serial0.println(fsReady?"LittleFS ready":"Cache mount failed");
  const bool buttonWake=wake==ESP_SLEEP_WAKEUP_EXT1;
  if(!mcx::syncDue(buttonWake,time(nullptr),syncDeadline)){
    showSelectedPage();
    sleepNow();return;
  }
  // The next scheduled sync runs even while Monitoring is selected.
  Serial0.println("Scheduled synchronization");
  diagnostics.attemptedAt=time(nullptr);diagnostics.result=mcx::Sync::Error;
  diagnostics.received=0;diagnostics.bundleHttp=0;diagnostics.heartbeatHttp=0;diagnostics.wifiAttempted=false;diagnostics.wifiConnected=false;diagnostics.rssi=0;diagnostics.error[0]=0;
  trustedRoots=String(MCX_TRUST_ROOTS)+MCX_EXTRA_CA;
  const bool online=fsReady&&connectNetwork();
  if(!fsReady)errorText("Montage LittleFS impossible");
  const char* result=online?downloadBundle():"error";
  diagnostics.attemptedAt=time(nullptr);
  if(strcmp(result,"displayed")==0){diagnostics.result=mcx::Sync::Updated;diagnostics.successAt=time(nullptr);}
  else if(strcmp(result,"unchanged")==0){diagnostics.result=mcx::Sync::Unchanged;diagnostics.successAt=time(nullptr);}
  else if(strcmp(result,"disabled")==0)diagnostics.result=mcx::Sync::Disabled;
  else if(strcmp(result,"no-frame")==0)diagnostics.result=mcx::Sync::NoFrame;
  Serial0.printf("Bundle result: %s\n",result);
  measuredBattery=batteryMv();
  if(online)heartbeat(result);
  stopNetwork();
  syncDeadline=mcx::nextDeadline(time(nullptr),refreshMinutes);
  showSelectedPage();sleepNow();
}
void loop(){}
