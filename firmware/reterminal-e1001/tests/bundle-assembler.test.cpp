#include "../src/bundle-assembler.h"
#include <cassert>
#include <cstdio>
#include <initializer_list>
using mcx::BundleAssembler;
static uint8_t body[BundleAssembler::TotalBytes+1],manifest[160],frame[48000];
int main(){
  for(size_t i=0;i<sizeof body;i++)body[i]=uint8_t(i*17+i/173);
  for(size_t fragment:{size_t(1),size_t(159),size_t(1024),size_t(4096),size_t(48001),sizeof body-1}){
    BundleAssembler a(manifest,frame);unsigned commits=0;
    auto commit=[&](unsigned part){assert(part==commits++);assert(part?memcmp(frame,body+160+(part-1)*48000,48000)==0:memcmp(manifest,body,160)==0);return true;};
    for(size_t i=0;i<sizeof body-1;){size_t n=fragment<sizeof body-1-i?fragment:sizeof body-1-i;assert(a.consume(body+i,n,commit)==n);i+=n;}
    assert(a.complete()&&commits==6&&a.received()==240160);
    assert(a.consume(body,1,commit)==0&&!a.complete()&&a.failed());
  }
  BundleAssembler partial(manifest,frame);assert(partial.consume(body,sizeof body-2,[](unsigned){return true;})==sizeof body-2&&!partial.complete());
  BundleAssembler bad(manifest,frame);assert(bad.consume(body,sizeof body-1,[](unsigned part){return part!=2;})==96160&&bad.failed()&&!bad.complete());
  BundleAssembler invalidManifest(manifest,frame);assert(invalidManifest.consume(body,400,[](unsigned){return false;})==160&&invalidManifest.failed());
  puts("Bundle assembly: fragmented, oversized, truncated and rejected segments: OK");
}
