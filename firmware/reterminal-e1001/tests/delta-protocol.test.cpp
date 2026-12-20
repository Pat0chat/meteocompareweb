#include "../src/delta-protocol.h"
#include <cassert>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <vector>
using namespace mcx;
static uint8_t frame[FRAME_BYTES];
static uint8_t expected(uint8_t id,size_t i){
  return id==5?255:id==0?i%251:(i%213<150?0:i%251);
}
struct Handler {
  Manifest m; unsigned commits=0,reuses=0;
  bool start(const Manifest& incoming){m=incoming;return true;}
  bool reuse(unsigned, uint8_t id,const uint8_t*){if(id!=5)return false;++reuses;memset(frame,255,FRAME_BYTES);return true;}
  bool commit(unsigned slot,uint8_t id,const uint8_t* hash){
    if(slot!=commits||id!=m.id(slot)||memcmp(hash,m.hash(slot),32))return false;
    for(size_t i=0;i<FRAME_BYTES;i++)if(frame[i]!=expected(id,i))return false;
    ++commits;return true;
  }
};
static std::vector<uint8_t> read(const char* path){std::ifstream f(path,std::ios::binary);assert(f);return {std::istreambuf_iterator<char>(f),{}};}
static bool parse(const std::vector<uint8_t>& data,size_t fragment,unsigned changed,unsigned reused){
  DeltaReader d(frame);Handler h;
  for(size_t i=0;i<data.size();){
    size_t n=fragment<data.size()-i?fragment:data.size()-i;
    const auto got=d.consume(data.data()+i,n,h);if(got!=n||d.failed())return false;i+=got;
  }
  return d.complete()&&d.received()==data.size()&&d.changed()==changed&&d.reused()==reused&&h.commits==changed+reused&&h.reuses==reused;
}
int main(int argc,char** argv){
  assert(argc==3);const auto full=read(argv[1]),delta=read(argv[2]);
  for(size_t fragment:{size_t(1),size_t(17),size_t(4096),size_t(100000)}){
    assert(parse(full,fragment,3,0));assert(parse(delta,fragment,2,1));
  }
  auto bad=delta;bad.pop_back();assert(!parse(bad,7,2,1));
  bad=delta;bad.push_back(1);assert(!parse(bad,17,2,1));
  bad=delta;bad[0]='?';assert(!parse(bad,21,2,1));
  bad=delta;bad[4]=7;assert(!parse(bad,19,2,1));
  bad=delta;bad[38]=5;assert(!parse(bad,47,2,1)); // duplicate ID
  bad=delta;bad[4+MANIFEST_BYTES+5]=3;assert(!parse(bad,1,2,1)); // unknown codec
  bad=delta;bad[4+MANIFEST_BYTES+6]=255;assert(!parse(bad,17,2,1)); // length overflow
  bad=delta;bad[HEADER_BYTES+13]^=1;assert(!parse(bad,4096,2,1)); // corrupted raw
  bad=delta;bad.back()^=1;assert(!parse(bad,7,2,1)); // corrupted RLE
  puts("MCX2 Worker-generated packets: streaming decode, reuse, corruption and truncation: OK");
}
