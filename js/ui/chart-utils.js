/** Shared SVG/chart primitives used by the application shell and lazy comparison views. */
function niceStep(raw){
  if(!Number.isFinite(raw)||raw<=0)return 1;
  const power=Math.pow(10,Math.floor(Math.log10(raw))),fraction=raw/power;
  const nice=fraction<=1?1:fraction<=2?2:fraction<=5?5:10;
  return nice*power;
}

/** Calculate chart bounds without spreading large forecast arrays into function arguments. */
export function chartScale(values,{includeZero=false,agreement=false,ticks=5,minSpan=.5,padding=.08}={}){
  let rawMin=Infinity,rawMax=-Infinity;
  for(const value of values||[]){
    if(!Number.isFinite(value))continue;
    if(value<rawMin)rawMin=value;
    if(value>rawMax)rawMax=value;
  }
  if(rawMin===Infinity)return {min:0,max:1,ticks:[0,1]};
  // Agreement is a percentage and retains its familiar reference scale.
  if(agreement)return {min:0,max:100,ticks:[0,25,50,75,100]};
  if(includeZero){rawMin=Math.min(0,rawMin);rawMax=Math.max(0,rawMax);}
  if(rawMax-rawMin<minSpan){const mid=(rawMin+rawMax)/2;rawMin=mid-minSpan/2;rawMax=mid+minSpan/2;}
  const padded=(rawMax-rawMin)*padding;rawMin-=padded;rawMax+=padded;
  const step=niceStep((rawMax-rawMin)/Math.max(2,ticks-1));
  let min=Math.floor(rawMin/step)*step,max=Math.ceil(rawMax/step)*step;
  if(includeZero){min=Math.min(0,min);max=Math.max(0,max);}
  const out=[];
  for(let value=min,guard=0;value<=max+step*.25&&guard<12;value+=step,guard++)out.push(Math.abs(value)<step/1000?0:value);
  return {min,max,ticks:out};
}

/** Select a stable number of labels, including both endpoints for any nonempty series. */
export function chartTickIndices(length,maxTicks=7){
  if(!Number.isFinite(length)||length<=0)return [];
  if(length<=1)return [0];
  const count=Math.ceil(length),limit=Math.max(2,Number.isFinite(maxTicks)?Math.floor(maxTicks):7);
  const step=Math.max(1,Math.ceil((count-1)/(limit-1))),out=[];
  for(let index=0;index<count;index+=step)out.push(index);
  if(out[out.length-1]!==count-1)out.push(count-1);
  return out;
}

/** Invalid and missing points are gaps, not SVG commands containing NaN. */
export function svgLinePath(points){
  const commands=[];
  let drawing=false;
  for(const point of points||[]){
    if(!Array.isArray(point)||!Number.isFinite(point[0])||!Number.isFinite(point[1])){
      drawing=false;
      continue;
    }
    commands.push(`${drawing?'L':'M'} ${point[0].toFixed(2)} ${point[1].toFixed(2)}`);
    drawing=true;
  }
  return commands.join(' ');
}
