#pragma once
#include <stdint.h>
// The deadline is wall-clock seconds retained in RTC across deep sleep. Set it
// after each network attempt (including failure), never after a cached page turn.
namespace mcx {
inline uint32_t intervalSeconds(uint32_t minutes){return (minutes==30||minutes==60||minutes==120||minutes==180||minutes==360?minutes:30)*60U;}
inline bool syncDue(bool buttonWake,int64_t now,int64_t deadline){return !buttonWake||deadline<=0||now>=deadline;}
inline int64_t nextDeadline(int64_t now,uint32_t minutes){return now+intervalSeconds(minutes);}
inline uint64_t sleepMicros(int64_t now,int64_t deadline,uint32_t minutes){int64_t left=deadline-now;const int64_t max=intervalSeconds(minutes);if(left<1)left=1;if(left>max)left=max;return uint64_t(left)*1000000ULL;}
}
