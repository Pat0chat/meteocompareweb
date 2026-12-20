#include "../src/navigation.h"
#include "../src/monitor-ui.h"
#include "../src/offline-policy.h"
#include <cassert>
#include <cstdio>
static uint8_t frame[48000];
int main(int argc,char** argv){
  using namespace mcx;
  Manifest pages;pages.bytes[0]=5;for(unsigned i=0;i<5;i++)pages.bytes[1+i*33]=i;
  Navigation n{0,false};
  n=navigate(n,Button::Previous,pages);assert(n.weatherPage==4&&!n.monitor);
  n=navigate(n,Button::Next,pages);assert(n.weatherPage==0&&!n.monitor);
  for(unsigned i=0;i<5;i++){n=navigate(n,Button::Next,pages);}assert(n.weatherPage==0);
  n=navigate(n,Button::Next,pages);n=navigate(n,Button::Monitor,pages);assert(n.weatherPage==1&&n.monitor);
  n=navigate(n,Button::None,pages);assert(n.monitor&&n.weatherPage==1);
  n=navigate(n,Button::Monitor,pages);assert(!n.monitor&&n.weatherPage==1);
  n=navigate(n,Button::Monitor,pages);n=navigate(n,Button::Next,pages);assert(!n.monitor&&n.weatherPage==2);
  n=navigate(n,Button::Monitor,pages);n=navigate(n,Button::Previous,pages);assert(!n.monitor&&n.weatherPage==1);
  assert(navigate({99,false},Button::None,pages).weatherPage==0);
  Manifest reordered;reordered.bytes[0]=3;reordered.bytes[1]=5;reordered.bytes[34]=0;reordered.bytes[67]=3;
  assert(navigate({3,false},Button::Next,reordered).weatherPage==5);
  assert(navigate({3,true},Button::Home,reordered).weatherPage==0);
  assert(navigate({3,false},Button::Refresh,reordered).monitor);
  assert(navigate({4,false},Button::None,reordered).weatherPage==5);
  assert(batteryPercent(4183)==98);assert(batteryPercent(3300)==0);assert(batteryPercent(0)==-1);assert(batteryPercent(4200)==100);
  char b[40];remainingLabel(2671,b,sizeof b);assert(strcmp(b,"00 h 45 min")==0);
  assert(!syncDue(true,1760000000,1760003600));
  MonitorState s{};s.result=Sync::Updated;s.bundleHttp=200;s.heartbeatHttp=200;s.wifiAttempted=true;s.wifiConnected=true;s.rssi=-62;s.received=17222;s.changedPages=1;s.reusedPages=5;s.successes=15;s.failures=2;recordBattery(s,4200);recordBattery(s,4190);recordBattery(s,4183);s.attemptedAt=s.successAt=1797328800;
  snprintf(s.weatherAt,sizeof s.weatherAt,"2026-12-15 09:30"); // illustrative
  MonitorView v{s,4183,true,6,6,289000,1048576,60,2671};
  renderMonitor(frame,v);
  // 24px clear horizontal margins, no text or primitives outside the screen.
  for(int y=0;y<480;y++)for(int x=0;x<3;x++)assert(frame[y*100+x]==255&&frame[y*100+97+x]==255);
  if(argc>1){FILE* f=fopen(argv[1],"wb");assert(f);assert(fwrite(frame,1,sizeof frame,f)==sizeof frame);fclose(f);}
  uint8_t previous[48000];memcpy(previous,frame,sizeof frame);
  v.state.result=Sync::Error;v.state.wifiConnected=false;v.state.bundleHttp=0;v.state.heartbeatHttp=0;v.state.received=0;
  snprintf(v.state.error,sizeof v.state.error,"Connexion Wi-Fi impossible");v.batteryMv=0;v.cachedPages=0;v.fsReady=false;
  renderMonitor(frame,v);assert(memcmp(previous,frame,sizeof frame)!=0);
  if(argc>2){FILE* f=fopen(argv[2],"wb");assert(f);assert(fwrite(frame,1,sizeof frame,f)==sizeof frame);fclose(f);}
  puts("Navigation, local monitor and offline timing: OK");
}
