#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>
namespace mcx {
// Reassemble the fixed v1 bundle without buffering the whole download.
// Callback must verify and persist each complete segment before accepting it.
// Buffers are owned by the caller and reused for local page rendering.
class BundleAssembler {
  uint8_t* manifest_;
  uint8_t* frame_;
  size_t offset_=0,received_=0;
  unsigned part_=0;
  bool failed_=false;
public:
  static constexpr size_t ManifestBytes=160,FrameBytes=48000,TotalBytes=240160;
  BundleAssembler(uint8_t* manifest,uint8_t* frame):manifest_(manifest),frame_(frame){}
  template<typename Commit> size_t consume(const uint8_t* data,size_t n,Commit commit){
    if(failed_)return 0;
    size_t accepted=0;
    while(accepted<n){
      if(part_==6){failed_=true;break;}
      uint8_t* dst=part_?frame_:manifest_;
      const size_t length=part_?FrameBytes:ManifestBytes;
      const size_t take=n-accepted<length-offset_?n-accepted:length-offset_;
      memcpy(dst+offset_,data+accepted,take);
      offset_+=take;accepted+=take;received_+=take;
      if(offset_==length){
        if(!commit(part_)){failed_=true;break;}
        ++part_;offset_=0;
      }
    }
    return accepted;
  }
  bool complete()const{return !failed_&&part_==6&&received_==TotalBytes;}
  bool failed()const{return failed_;}
  size_t received()const{return received_;}
};
}
