#include "../src/offline-policy.h"
#include <cassert>
int main(){
  using namespace mcx;
  const int64_t start=1760000000, deadline=nextDeadline(start,30);
  assert(deadline==start+1800);
  assert(syncDue(false,start,0)); // cold boot
  assert(syncDue(false,deadline,deadline)); // timer wake
  assert(!syncDue(true,start+100,deadline));
  assert(sleepMicros(start+100,deadline,30)==1700000000ULL);
  // Repeated buttons do not postpone the original deadline.
  for(int64_t now=start+200;now<deadline;now+=200){assert(!syncDue(true,now,deadline));assert(sleepMicros(now,deadline,30)==uint64_t(deadline-now)*1000000ULL);}
  assert(syncDue(true,deadline,deadline));
  assert(syncDue(true,start,0));
  assert(sleepMicros(deadline+1,deadline,30)==1000000ULL);
  assert(sleepMicros(start-86400,deadline,30)==1800000000ULL);
  // RTC time also advances before a successful first NTP sync.
  const auto retry=nextDeadline(20,30);assert(!syncDue(true,40,retry));assert(syncDue(false,retry,retry));
  assert(nextDeadline(start,360)==start+21600);
  assert(nextDeadline(start,0)==start+1800);
}
