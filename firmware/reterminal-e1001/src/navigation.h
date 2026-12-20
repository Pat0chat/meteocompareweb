#pragma once
#include <stdint.h>
#include "delta-protocol.h"
namespace mcx {
enum class Button : uint8_t { None, Previous, Next, Monitor, Home, Refresh };
struct Navigation { uint8_t weatherPage; bool monitor; };
// Store ID, not slot index, so a reordered admin list preserves the chosen page.
inline Navigation navigate(Navigation n,Button b,const Manifest& pages){
  if(!pages.valid()){n.weatherPage=0;if(b==Button::Monitor)n.monitor=!n.monitor;else if(b==Button::Refresh)n.monitor=true;return n;}
  int slot=pages.slot(n.weatherPage);
  if(slot<0){slot=0;n.weatherPage=pages.id(0);}
  if(b==Button::Monitor)n.monitor=!n.monitor;
  else if(b==Button::Refresh)n.monitor=true;
  else if(b==Button::Home){n.weatherPage=pages.slot(0)>=0?0:pages.id(0);n.monitor=false;}
  else if(b==Button::Previous||b==Button::Next){
    n.weatherPage=pages.id((slot+(b==Button::Previous?pages.count()-1:1))%pages.count());n.monitor=false;
  }
  return n;
}
}
