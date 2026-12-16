import json,base64,io,math,os
from PIL import Image,ImageFont,ImageDraw
import cairosvg
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'js/server'
font_dir=Path(os.environ.get('MCX_FONT_DIR','/usr/share/fonts/opentype/inter'))
# Bake only the pixel artwork needed by the e-paper renderer, no original font files.
chars=''.join(chr(c) for c in range(32,127))+''.join(chr(c) for c in range(160,256))+''.join(chr(c) for c in range(256,384))+'–—…’·−'
chars=''.join(dict.fromkeys(chars))
fonts={}
for weight,sizes in [('regular',[12,14,16,18,20,24]),('bold',[14,16,18,20,24,28,32,40,64,76,88,100])]:
    for size in sizes:
        f=ImageFont.truetype(str(font_dir/('Inter-'+('Regular' if weight=='regular' else 'SemiBold')+'.otf')),size)
        glyphs={}
        for c in (chars if size<=40 else '0123456789−-°—? '):
            left,top,right,bottom=f.getbbox(c,anchor='ls');w=right-left;h=bottom-top
            if w<=0 or h<=0: glyphs[c]=[round(f.getlength(c)*16),0,0,0,0,''];continue
            img=Image.new('L',(w,h));ImageDraw.Draw(img).text((-left,-top),c,font=f,anchor='ls',fill=255)
            # threshold slightly below half to keep small regular lettering legible.
            mask=img.point(lambda p:255 if p>=105 else 0,'1')
            glyphs[c]=[round(f.getlength(c)*16),left,top,w,h,base64.b64encode(mask.tobytes()).decode()]
        asc,desc=f.getmetrics();fonts[weight+str(size)]={'ascent':asc,'descent':desc,'glyphs':glyphs}
# Pictograms, consistent rounded monochrome outlines. Render exact native pixel sizes.
cloud='<path d="M18 45 C8 45 4 38 4 30 C4 22 10 16 19 16 C23 7 31 4 40 6 C49 7 55 14 57 22 C65 20 73 25 73 33 C73 40 68 45 59 45 Z" fill="white"/>'
# standard box 80 x 80 (viewBox). Weather symbols centered optical footprint.
def sun(cx,cy,r):
    a=[f'<circle cx="{cx}" cy="{cy}" r="{r}"/>']
    for j in range(8):
        t=j*math.pi/4;a.append(f'<path d="M{cx+(r+6)*math.cos(t):.2f} {cy+(r+6)*math.sin(t):.2f} L{cx+(r+12)*math.cos(t):.2f} {cy+(r+12)*math.sin(t):.2f}"/>')
    return ''.join(a)
def drops(n=3):return ''.join(f'<path d="M{x} 54 l-4 9"/>' for x in ([24,40,56] if n==3 else [32,48]))
def snow():return ''.join(f'<path d="M{x-4} 60 h8 M{x} 56 v8 M{x-3} 57 l6 6 M{x-3} 63 l6 -6"/>' for x in [24,40,56])
cloud_center=f'<g transform="translate(1 13)">{cloud}</g>'
cloud_top=f'<g transform="translate(1 4)">{cloud}</g>'
icons={'CLEAR':sun(40,40,18),'MAINLY_CLEAR':sun(28,27,15)+f'<g transform="translate(13 27) scale(.83)">{cloud}</g>','PARTLY_CLOUDY':sun(28,27,15)+f'<g transform="translate(9 26) scale(.90)">{cloud}</g>','OVERCAST':cloud_center,'FOG':cloud_top+'<path d="M13 57 H67 M20 66 H60"/>','DRIZZLE':cloud_top+drops(2),'RAIN_SHOWERS':sun(24,22,12)+f'<g transform="translate(12 14) scale(.86)">{cloud}</g>'+drops(),'RAIN':cloud_top+drops(),'SNOW_SHOWERS':sun(24,22,12)+f'<g transform="translate(12 14) scale(.86)">{cloud}</g>'+snow(),'SNOW':cloud_top+snow(),'FREEZING_RAIN':cloud_top+'<path d="M25 54 l-5 10 M55 54 l-5 10 M36 60 h8 M40 56 v8 M37 57 l6 6 M37 63 l6 -6"/>','THUNDERSTORM':cloud_top+'<path d="M43 40 L32 57 H43 L36 73 L56 51 H44 L49 40" fill="white"/>','UNKNOWN':'<circle cx="40" cy="40" r="24"/><path d="M31 31 C31 20 51 20 51 32 C51 40 40 40 40 47 M40 55 v1"/>'}
art={}
for size in [36,44,52,64,112,144,184]:
    art[str(size)]={}
    for key,body in icons.items():
        svg=f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 80 80"><rect width="80" height="80" fill="white"/><g fill="none" stroke="black" stroke-width="2.65" stroke-linecap="round" stroke-linejoin="round">{body}</g></svg>'
        im=Image.open(io.BytesIO(cairosvg.svg2png(bytestring=svg.encode()))).convert('L')
        # 1 in our artwork means ink, 0 background
        mask=im.point(lambda p:255 if p<=155 else 0,'1')
        art[str(size)][key]=base64.b64encode(mask.tobytes()).decode()
(root/'display-artwork.js').write_text('// Generated monochrome pixel artwork. Inter source attribution: DISPLAY-ARTWORK-LICENSE.txt.\n// No font binaries or runtime font engine; only raster glyphs and original weather pictograms.\nexport const GLYPHS='+json.dumps(fonts,ensure_ascii=False,separators=(',',':'))+';\nexport const ICONS='+json.dumps(art,separators=(',',':'))+';\n')
