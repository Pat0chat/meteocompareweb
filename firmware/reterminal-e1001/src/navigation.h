#pragma once
#include <stdint.h>
namespace mcx {
constexpr uint8_t WEATHER_PAGES=5;
enum class Button : uint8_t { None, Previous, Next, Monitor };
struct Navigation { uint8_t weatherPage; bool monitor; };
// Monitor toggles back to the last weather page. A white key exits monitor
// and moves one page in the requested direction, exactly as in weather mode.
inline Navigation navigate(Navigation n,Button b){
  if(n.weatherPage>=WEATHER_PAGES)n={0,false};
  if(b==Button::Monitor)n.monitor=!n.monitor;
  else if(b==Button::Previous||b==Button::Next){
    n.weatherPage=(n.weatherPage+(b==Button::Previous?WEATHER_PAGES-1:1))%WEATHER_PAGES;
    n.monitor=false;
  }
  return n;
}
}
