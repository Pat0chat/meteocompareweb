#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
namespace mcx {
constexpr char FIRMWARE[]="2.0.0";
enum class Sync : uint8_t { Never, Updated, Unchanged, Error, Disabled, NoFrame };
struct MonitorState {
  Sync result;
  int64_t attemptedAt,successAt;
  int16_t bundleHttp,heartbeatHttp,rssi;
  bool wifiAttempted,wifiConnected;
  uint32_t received,successes,failures;
  uint8_t changedPages,reusedPages,batterySamples;
  uint16_t batteryHistory[8];
  char weatherAt[21]; // UTC, ISO 8601 date/time truncated to minutes for display
  bool workerError;
  char error[96];
};
inline const char* syncLabel(Sync s){
  switch(s){
    case Sync::Updated:return "Réussie";
    case Sync::Unchanged:return "À jour (304)";
    case Sync::Error:return "Échec";
    case Sync::Disabled:return "Écran désactivé";
    case Sync::NoFrame:return "Aucune donnée";
    default:return "Jamais";
  }
}
inline int batteryPercent(int mv){
  if(mv<2500||mv>5000)return -1;
  int p=(mv-3300+4)/9;
  return p<0?0:p>100?100:p;
}
inline void recordBattery(MonitorState& s,int mv){
  if(batteryPercent(mv)<0)return;
  if(s.batterySamples>8)s.batterySamples=0;
  if(s.batterySamples==8){for(unsigned i=1;i<8;i++)s.batteryHistory[i-1]=s.batteryHistory[i];s.batterySamples=7;}
  s.batteryHistory[s.batterySamples++]=mv;
}
inline void utcStamp(int64_t epoch,char* out,size_t len){
  if(epoch<1700000000){snprintf(out,len,"Indisponible");return;}
  time_t t=static_cast<time_t>(epoch);struct tm tmv;
  if(!gmtime_r(&t,&tmv)||!strftime(out,len,"%d/%m %H:%M UTC",&tmv))snprintf(out,len,"Indisponible");
}
inline void remainingLabel(uint64_t seconds,char* out,size_t len){
  // Minutes are rounded up and the timestamp is a snapshot (not a live clock).
  const unsigned long m=static_cast<unsigned long>((seconds+59)/60);
  snprintf(out,len,"%02lu h %02lu min",m/60,m%60);
}
}
