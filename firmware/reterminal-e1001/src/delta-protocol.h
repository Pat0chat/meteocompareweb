#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>
namespace mcx {
constexpr uint8_t MAX_PAGES=6;
constexpr size_t FRAME_BYTES=48000,MANIFEST_BYTES=1+MAX_PAGES*33,HEADER_BYTES=4+MANIFEST_BYTES+MAX_PAGES*5;
struct Manifest {
  uint8_t bytes[MANIFEST_BYTES]={};
  uint8_t count()const{return bytes[0];}
  uint8_t id(unsigned slot)const{return bytes[1+slot*33];}
  const uint8_t* hash(unsigned slot)const{return bytes+2+slot*33;}
  uint8_t* hash(unsigned slot){return bytes+2+slot*33;}
  int slot(uint8_t wanted)const{for(unsigned i=0;i<count()&&i<MAX_PAGES;i++)if(id(i)==wanted)return i;return -1;}
  bool valid()const{
    if(count()==0||count()>MAX_PAGES)return false;
    unsigned seen=0;
    for(unsigned i=0;i<count();i++){if(id(i)>=MAX_PAGES||(seen&(1U<<id(i))))return false;seen|=1U<<id(i);}
    for(size_t i=1+count()*33;i<MANIFEST_BYTES;i++)if(bytes[i])return false;
    return true;
  }
};
inline uint32_t big32(const uint8_t* p){return (uint32_t(p[0])<<24)|(uint32_t(p[1])<<16)|(uint32_t(p[2])<<8)|p[3];}
class RleDecoder{
  uint8_t* out_;size_t pos_=0;unsigned pending_=0;bool run_=false;
public:
  explicit RleDecoder(uint8_t* out):out_(out){}
  void reset(){pos_=0;pending_=0;run_=false;}
  bool feed(uint8_t b){
    if(!pending_){pending_=(b&127)+1;run_=b>=128;return pos_+pending_<=FRAME_BYTES;}
    if(run_){memset(out_+pos_,b,pending_);pos_+=pending_;pending_=0;}
    else{out_[pos_++]=b;--pending_;}return true;
  }
  bool complete()const{return !pending_&&pos_==FRAME_BYTES;}
};
// Handler start(manifest), reuse(slot,id,digest), commit(slot,id,digest).
// A frame is assembled in the single caller-provided framebuffer.
class DeltaReader {
  uint8_t header_[HEADER_BYTES]={};
  uint8_t* frame_;
  RleDecoder rle_;
  Manifest manifest_;
  size_t headerPos_=0,received_=0,partPos_=0;
  unsigned part_=0;
  bool failed_=false,started_=false;
  uint8_t changed_=0,reused_=0;
  uint8_t codec(unsigned i)const{return header_[4+MANIFEST_BYTES+5*i];}
  uint32_t length(unsigned i)const{return big32(header_+4+MANIFEST_BYTES+5*i+1);}
  bool readHeader(){
    if(memcmp(header_,"MCX2",4)!=0)return false;
    memcpy(manifest_.bytes,header_+4,MANIFEST_BYTES);
    if(!manifest_.valid())return false;
    for(unsigned i=0;i<MAX_PAGES;i++){
      const auto c=codec(i);const auto n=length(i);
      if(i>=manifest_.count()){if(c||n)return false;}
      else if(!((c==0&&n==0)||(c==1&&n==FRAME_BYTES)||(c==2&&n>0&&n<FRAME_BYTES)))return false;
    }return true;
  }
  template<class H> bool skipReused(H& h){
    while(part_<manifest_.count()&&codec(part_)==0){
      if(!h.reuse(part_,manifest_.id(part_),manifest_.hash(part_))||!h.commit(part_,manifest_.id(part_),manifest_.hash(part_)))return false;
      ++part_;++reused_;
    }return true;
  }
public:
  explicit DeltaReader(uint8_t* frame):frame_(frame),rle_(frame){}
  template<class H> size_t consume(const uint8_t* bytes,size_t n,H& h){
    if(failed_)return 0;
    size_t i=0;
    while(i<n&&!failed_){
      if(!started_){
        size_t take=n-i<HEADER_BYTES-headerPos_?n-i:HEADER_BYTES-headerPos_;
        memcpy(header_+headerPos_,bytes+i,take);headerPos_+=take;i+=take;received_+=take;
        if(headerPos_==HEADER_BYTES){
          if(!readHeader()||!h.start(manifest_)){failed_=true;break;}
          started_=true;if(!skipReused(h))failed_=true;
        }continue;
      }
      if(part_>=manifest_.count()){failed_=true;break;}
      const size_t remain=length(part_)-partPos_,take=n-i<remain?n-i:remain;
      if(codec(part_)==1){memcpy(frame_+partPos_,bytes+i,take);partPos_+=take;i+=take;received_+=take;}
      else{
        for(size_t j=0;j<take;j++){const uint8_t b=bytes[i++];++partPos_;++received_;if(!rle_.feed(b)){failed_=true;break;}}
      }
      if(failed_)break;
      if(partPos_==length(part_)){
        if((codec(part_)==2&&!rle_.complete())||!h.commit(part_,manifest_.id(part_),manifest_.hash(part_))){failed_=true;break;}
        ++changed_;++part_;partPos_=0;rle_.reset();if(!skipReused(h))failed_=true;
      }
    }return i;
  }
  bool complete()const{return started_&&!failed_&&part_==manifest_.count();}
  bool failed()const{return failed_;}
  size_t received()const{return received_;}
  uint8_t changed()const{return changed_;}
  uint8_t reused()const{return reused_;}
};
}
