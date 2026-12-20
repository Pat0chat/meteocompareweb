#pragma once
#include "monitor-font.h"
#include "monitor-state.h"
#include <stddef.h>
namespace mcx {
struct MonitorView {
  MonitorState state;
  int batteryMv;
  bool fsReady;
  uint8_t cachedPages,expectedPages;
  uint32_t usedBytes,totalBytes,refreshMinutes;
  uint64_t remainingSeconds;
};
// Same 800 x 480, MSB first, white=1 format as the server. No second framebuffer.
class MonitorRaster {
  uint8_t* frame;
  static uint16_t next(const char*& p){
    const uint8_t a=*p++;
    if(a<128)return a;
    if((a&0xe0)==0xc0&&(*p&0xc0)==0x80){const uint8_t b=*p++;return ((a&31)<<6)|(b&63);}
    if((a&0xf0)==0xe0&&p[0]&&p[1]&&(p[0]&0xc0)==0x80&&(p[1]&0xc0)==0x80){const uint8_t b=*p++,c=*p++;return ((a&15)<<12)|((b&63)<<6)|(c&63);}
    return '?';
  }
  static const Glyph& glyph(const Font& f,uint16_t code){
    for(uint16_t i=0;i<f.count;i++)if(f.glyphs[i].code==code)return f.glyphs[i];
    for(uint16_t i=0;i<f.count;i++)if(f.glyphs[i].code=='?')return f.glyphs[i];
    return f.glyphs[0];
  }
public:
  explicit MonitorRaster(uint8_t* bytes):frame(bytes){memset(frame,255,48000);}
  void pixel(int x,int y,bool black=true){
    if(x<0||y<0||x>=800||y>=480)return;
    const uint8_t bit=128>>(x&7);auto& b=frame[y*100+x/8];
    if(black)b&=~bit;else b|=bit;
  }
  void rect(int x,int y,int w,int h,bool black=true){for(int j=y;j<y+h;j++)for(int i=x;i<x+w;i++)pixel(i,j,black);}
  void outline(int x,int y,int w,int h){rect(x+3,y,w-6,1);rect(x+3,y+h-1,w-6,1);rect(x,y+3,1,h-6);rect(x+w-1,y+3,1,h-6);rect(x+1,y+1,2,2);rect(x+w-3,y+1,2,2);rect(x+1,y+h-3,2,2);rect(x+w-3,y+h-3,2,2);}
  void text(const char* s,int x,int baseline,int width,const Font& f,bool black=true){
    int advance=0;
    while(*s){
      const Glyph& g=glyph(f,next(s));const int xx=x+(advance+8)/16+g.x;
      if(xx+g.w>x+width||(advance+g.advance+8)/16>width)break;
      const uint8_t* bits=f.bits+g.offset;const int stride=(g.w+7)/8;
      for(int y=0;y<g.h;y++)for(int i=0;i<g.w;i++)if((bits[y*stride+i/8]&(128>>(i&7)))&&xx+i>=x)pixel(xx+i,baseline+g.y+y,black);
      advance+=g.advance;
    }
  }
};
inline void renderMonitor(uint8_t* frame,const MonitorView& v){
  MonitorRaster r(frame);
  const auto& s=v.state;
  char b[112],c[48];
  r.text("MeteoCompare",24,34,400,bold24);
  snprintf(b,sizeof b,"reTerminal E1001  ·  v%s",FIRMWARE);
  r.text(b,537,32,239,regular14);
  r.rect(24,46,752,2);
  r.text("Monitoring",24,86,330,bold32);
  r.text("État du terminal au dernier réveil",435,83,341,regular16);
  // Three equal-width cards. Each metric has a reserved title, value and supporting line.
  r.outline(24,102,244,126);r.outline(278,102,244,126);r.outline(532,102,244,126);
  r.text("BATTERIE",38,126,210,bold20);
  const int percent=batteryPercent(v.batteryMv);
  if(percent>=0)snprintf(b,sizeof b,"~%d %%",percent);else snprintf(b,sizeof b,"—");
  r.text(b,38,172,212,bold40);
  if(percent>=0)snprintf(b,sizeof b,"%d mV  ·  estimation",v.batteryMv);else snprintf(b,sizeof b,"Mesure indisponible");
  r.text(b,38,197,215,regular14);
  if(s.batterySamples>=2&&s.batterySamples<=8){
    snprintf(b,sizeof b,"Variation : %+d mV / %u relevés",int(s.batteryHistory[s.batterySamples-1])-int(s.batteryHistory[0]),s.batterySamples);r.text(b,38,216,215,regular14);
  }else{r.outline(38,207,210,9);if(percent>=0)r.rect(41,210,204*percent/100,3);}
  r.text("WI-FI",292,126,216,bold20);
  r.text("En veille",292,170,215,bold32);
  if(s.wifiConnected)snprintf(b,sizeof b,"Dernier accès : OK (%d dBm)",s.rssi);
  else snprintf(b,sizeof b,"%s",s.wifiAttempted?"Dernier accès : non connecté":"Dernier accès : non testé");
  r.text(b,292,197,217,regular14);
  r.text("Radio coupée pour économiser",292,216,217,regular14);
  r.text("PROCHAINE SYNCHRO",546,126,216,bold16);
  remainingLabel(v.remainingSeconds,b,sizeof b);r.text(b,546,170,216,bold32);
  snprintf(b,sizeof b,"Intervalle : %lu min",(unsigned long)v.refreshMinutes);r.text(b,546,197,216,regular14);
  r.text("Délai au dernier réveil",546,216,216,regular14);
  r.text("SYNCHRONISATION",24,257,365,bold20);
  r.text("DONNÉES LOCALES",414,257,360,bold20);
  r.rect(24,266,362,1);r.rect(414,266,362,1);
  r.text(syncLabel(s.result),24,298,362,bold24);
  if(s.bundleHttp)snprintf(b,sizeof b,"Paquet HTTP %d",s.bundleHttp);else snprintf(b,sizeof b,"Paquet : non interrogé");
  if(s.heartbeatHttp){snprintf(c,sizeof c,"  ·  télémétrie %d",s.heartbeatHttp);strncat(b,c,sizeof b-strlen(b)-1);}
  r.text(b,24,319,362,regular16);
  utcStamp(s.attemptedAt,c,sizeof c);snprintf(b,sizeof b,"Tentative : %s",c);r.text(b,24,341,362,regular16);
  utcStamp(s.successAt,c,sizeof c);snprintf(b,sizeof b,"Dernier succès : %s",c);r.text(b,24,363,362,regular16);
  if(s.result==Sync::Never)snprintf(b,sizeof b,"Réception : —");
  else if(s.result==Sync::Unchanged)snprintf(b,sizeof b,"Reçu : 0 octet (cache à jour)");
  else snprintf(b,sizeof b,"Reçu : %lu octets · %u page(s)",(unsigned long)s.received,s.changedPages);
  r.text(b,24,385,362,regular16);
  snprintf(b,sizeof b,"%u / %u pages vérifiées",v.cachedPages,v.expectedPages);r.text(b,414,298,362,bold24);
  if(v.fsReady)snprintf(b,sizeof b,"LittleFS : %lu / %lu Kio",(unsigned long)(v.usedBytes/1024),(unsigned long)(v.totalBytes/1024));
  else snprintf(b,sizeof b,"LittleFS : indisponible");
  r.text(b,414,319,362,regular16);
  if(s.weatherAt[0])snprintf(b,sizeof b,"Météo : %.16s UTC",s.weatherAt);else snprintf(b,sizeof b,"Date météo : indisponible");
  r.text(b,414,341,362,regular16);
  snprintf(b,sizeof b,"%u transférée(s) · %u réutilisée(s)",s.changedPages,s.reusedPages);r.text(b,414,363,362,regular16);
  snprintf(b,sizeof b,"Synchros OK : %lu · Échecs : %lu",(unsigned long)s.successes,(unsigned long)s.failures);r.text(b,414,385,362,regular16);
  // The sync error is never replaced by a heartbeat status; cache and server errors have their own fields.
  r.outline(24,402,752,40);
  r.text("Diagnostic",38,428,105,bold20);
  const char* message=s.error[0]?s.error:(!v.expectedPages||v.cachedPages!=v.expectedPages)?"Cache météo incomplet":s.workerError?"Le Worker conserve une météo antérieure":"Aucune erreur détectée";
  r.text(message,155,427,609,regular16);
  r.rect(24,451,752,1);
  r.text("Vert : retour  ·  Vert long : synchro  ·  Milieu long : accueil",24,472,540,regular14);
  r.text("Écran local · hors ligne",621,472,155,regular14);
}
}
