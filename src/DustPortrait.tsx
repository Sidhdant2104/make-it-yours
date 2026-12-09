import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readPortraitPixels, type FaceMotionData } from './portraitSegmentation';
import { defaultPortraitFidelity, type PortraitStyle, type PortraitFidelity, type TypographyMode } from './data';

export type PortraitSettings = { intensity:number; size:number; speed:number; brightness:number; sensitivity:number };
type PortraitPixels = { image:ImageData; face?:FaceMotionData };
type Cell = { x:number; y:number; startX:number; startY:number; glyph:number; alpha:number; tone:number; arrival:number; seed:number; face:number; hair:number; body:number; iris:number };
type Pointer = { x:number; y:number; active:boolean; mode:number };
const PIXEL_GLYPHS = " .,:;!'`^~-=+*/\\|()[]{}<>ilItfrxvcz0123456789CLJQOUabdeghknopqsuyXZ#%&@$MW";
const SYMBOL_GLYPHS = " .,:;!'`^~-=+*/\\|()[]{}<>!?+*#%@";
const TEXT_GLYPHS = " .,:;!'`^~-=+*/\\|()[]{}<>!?0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ#%@";
const FLIGHT_SECONDS = 7.4;
const ASSEMBLY_TOTAL_SECONDS = FLIGHT_SECONDS + .82;
const FRAME_INTERVAL = 1000 / 30;

function clamp(n:number,min=0,max=1){return Math.max(min,Math.min(max,n));}
function smooth(a:number,b:number,t:number){const n=clamp((t-a)/(b-a));return n*n*(3-2*n);}
function hash(n:number){const v=Math.sin(n*127.1+311.7)*43758.5453;return v-Math.floor(v);}
function reducedMotion(){return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false;}

function paletteFor(style:PortraitStyle,mode:TypographyMode,text:string){
  if(style==='typography'){
    if(mode==='symbols')return SYMBOL_GLYPHS;
    // A fixed luminance ramp keeps text texture tied to the photograph rather than random.
    const letters=Array.from((text||'SOLENNE').toUpperCase()).filter(c=>/[A-Z0-9]/.test(c)).join('');
    return `${TEXT_GLYPHS}${letters}`;
  }
  if(style==='hologram')return ' .·:;-=+*#%@';
  return PIXEL_GLYPHS;
}

function orderByInkDensity(input:string){
  const chars=Array.from(new Set(input));
  const sample=document.createElement('canvas');sample.width=64;sample.height=64;
  const ctx=sample.getContext('2d',{willReadFrequently:true});if(!ctx)return chars.join('');
  ctx.font='52px ui-monospace, SFMono-Regular, Menlo, monospace';ctx.textAlign='center';ctx.textBaseline='middle';
  const density=(char:string)=>{ctx.clearRect(0,0,64,64);ctx.fillStyle='#fff';ctx.fillText(char,32,32,60);const pixels=ctx.getImageData(0,0,64,64).data;let sum=0;for(let i=3;i<pixels.length;i+=4)sum+=pixels[i];return sum;};
  return chars.sort((a,b)=>density(a)-density(b)).join('');
}

function readLuma(data:Uint8ClampedArray,i:number){return (data[i]*.2126+data[i+1]*.7152+data[i+2]*.0722)/255;}

function buildCells(source:ImageData,face:FaceMotionData|undefined,draw:{x:number;y:number;width:number;height:number},cellWidth:number,mobile:boolean){
  const rowHeight=cellWidth*1.42;
  let columns=Math.max(2,Math.floor(draw.width/cellWidth));
  let rows=Math.max(2,Math.floor(draw.height/rowHeight));
  const maxCells=mobile?16500:42000;
  if(columns*rows>maxCells){const scale=Math.sqrt(columns*rows/maxCells);columns=Math.max(2,Math.floor(columns/scale));rows=Math.max(2,Math.floor(rows/scale));}
  const {width,height,data}=source;
  const histogram=new Uint32Array(256);let opaque=0;
  for(let y=0;y<height;y+=2)for(let x=0;x<width;x+=2){const i=(y*width+x)*4;if(data[i+3]<80)continue;histogram[Math.round(readLuma(data,i)*255)]++;opaque++;}
  const quantile=(q:number)=>{const goal=opaque*q;let count=0;for(let i=0;i<256;i++){count+=histogram[i];if(count>=goal)return i/255;}return 1;};
  const low=quantile(.025),high=Math.max(low+.18,quantile(.975));
  const cells:Cell[]=[];
  const bounds=face?.bounds;
  const faceH=bounds?Math.max(.08,bounds.bottom-bounds.top):.3;
  const faceW=bounds?Math.max(.08,bounds.right-bounds.left):.26;
  const fx=bounds?(bounds.left+bounds.right)/2:.5;
  const fy=bounds?(bounds.top+bounds.bottom)/2:.22;
  const eyes=face?.irises||[];
  for(let row=0;row<rows;row++)for(let col=0;col<columns;col++){
    const nx=(col+.5)/columns,ny=(row+.5)/rows;
    const sx=Math.min(width-1,Math.floor(nx*width)),sy=Math.min(height-1,Math.floor(ny*height));
    const i=(sy*width+sx)*4,alpha=data[i+3]/255;
    if(alpha<.18)continue;
    // Local contrast is blended with global percentiles so shadows retain structure
    // without introducing CLAHE tile noise or flattening the lower body.
    const raw=readLuma(data,i);
    const left=readLuma(data,((sy*width+Math.max(0,sx-3))*4));
    const right=readLuma(data,((sy*width+Math.min(width-1,sx+3))*4));
    const up=readLuma(data,((Math.max(0,sy-3)*width+sx)*4));
    const down=readLuma(data,((Math.min(height-1,sy+3)*width+sx)*4));
    const edge=clamp((Math.abs(right-left)+Math.abs(down-up))*1.7);
    const normalized=clamp((raw-low)/(high-low));
    const tone=clamp(Math.pow(normalized,.78)+edge*.12);
    const isFace=bounds?nx>=bounds.left-faceW*.10&&nx<=bounds.right+faceW*.10&&ny>=bounds.top-faceH*.12&&ny<=bounds.bottom+faceH*.12:Math.hypot((nx-fx)/faceW,(ny-fy)/faceH)<1.15;
    const head=ny<fy+faceH*.78;
    const hair=head&&!isFace;
    const body=ny>fy+faceH*.22&&!isFace;
    let order:number;
    if(isFace)order=.025+clamp((ny-(fy-faceH*.5))/faceH)*.08+hash(row*columns+col)*.07;
    else if(hair)order=.11+hash(row*columns+col+93)*.12;
    else order=.26+clamp((ny-(fy+faceH*.35))/Math.max(.18,1-(fy+faceH*.35)))*.65+hash(row*columns+col+179)*.09;
    const iris=eyes.reduce((m,eye)=>Math.max(m,Math.exp(-(((nx-eye.x)**2+(ny-eye.y)**2)/(2*Math.max(.003,eye.radius*1.7)**2)))),0);
    const jitterSeed=row*columns+col;
    const tx=draw.x+(col+.5)*draw.width/columns+(hash(jitterSeed+701)-.5)*draw.width/columns*.18;
    const ty=draw.y+(row+.5)*draw.height/rows+(hash(jitterSeed+991)-.5)*draw.height/rows*.14;
    const angle=hash(row*columns+col+331)*Math.PI*2;
    const radius=(.28+hash(row*columns+col+599)*.8)*Math.min(draw.width,draw.height)*.44;
    cells.push({x:tx,y:ty,startX:tx+Math.cos(angle)*radius,startY:ty+Math.sin(angle)*radius,glyph:0,alpha:alpha*(.28+.72*Math.pow(tone,.62)),tone,arrival:order,seed:hash(row*columns+col+11),face:isFace?1:0,hair:hair?1:0,body:body?1:0,iris:clamp(iris)});
  }
    return {cells,columns,rows,cellWidth:draw.width/columns,rowHeight:draw.height/rows};
}

export default function DustPortrait({imageUrl,className='',reduced=false,compact=false,settings:settingsOverride,style='pixel',fidelity=defaultPortraitFidelity,typographyMode='message',typographyText='YOUR LIGHT',accent='#f6c453',replayKey=0,onComplete,onError}:{imageUrl:string;className?:string;reduced?:boolean;compact?:boolean;settings?:Partial<PortraitSettings>;style?:PortraitStyle;fidelity?:PortraitFidelity;typographyMode?:TypographyMode;typographyText?:string;accent?:string;replayKey?:number;onComplete?:()=>void;onError?:()=>void}){
  const host=useRef<HTMLDivElement>(null),canvasRef=useRef<HTMLCanvasElement>(null);
  const pointer=useRef<Pointer>({x:-10000,y:-10000,active:false,mode:0});
  const callbacks=useRef({onComplete,onError});callbacks.current={onComplete,onError};
  const [portrait,setPortrait]=useState<PortraitPixels>();
  const [error,setError]=useState(false);
  const settings=useMemo(()=>({intensity:settingsOverride?.intensity??1,size:settingsOverride?.size??1,speed:settingsOverride?.speed??1,brightness:settingsOverride?.brightness??1,sensitivity:settingsOverride?.sensitivity??1}),[settingsOverride?.intensity,settingsOverride?.size,settingsOverride?.speed,settingsOverride?.brightness,settingsOverride?.sensitivity]);

  useEffect(()=>{
    let cancelled=false;setPortrait(undefined);setError(false);
    const image=new Image();image.crossOrigin='anonymous';
    image.onload=()=>{void readPortraitPixels(image,1600,false,1800).then(({bodyPixels,faceMotion})=>{if(!cancelled)setPortrait({image:bodyPixels,face:faceMotion});}).catch(()=>{if(!cancelled){setError(true);callbacks.current.onError?.();}});};
    image.onerror=()=>{if(!cancelled){setError(true);callbacks.current.onError?.();}};
    image.src=imageUrl;
    return()=>{cancelled=true;image.onload=null;image.onerror=null;};
  },[imageUrl]);

  useEffect(()=>{
    const canvas=canvasRef.current,element=host.current;
    if(!canvas||!element||!portrait)return;
    const context=canvas.getContext('2d',{alpha:false,desynchronized:true});if(!context){setError(true);callbacks.current.onError?.();return;}
    let raf=0,lastDraw=0,start=performance.now(),completeCalled=false,frameData:ReturnType<typeof buildCells>|undefined;
    let settledLayers:{base:HTMLCanvasElement;body:HTMLCanvasElement;hair:HTMLCanvasElement;eyes:HTMLCanvasElement}|undefined;
    let gazeX=0,gazeY=0;
    let cssWidth=0,cssHeight=0,dpr=1;
    const glyphs=orderByInkDensity(paletteFor(style,typographyMode,typographyText));
    const refresh=()=>{
      const rect=element.getBoundingClientRect();cssWidth=Math.max(1,rect.width);cssHeight=Math.max(1,rect.height);dpr=Math.min(window.devicePixelRatio||1,1.6);
      canvas.width=Math.max(1,Math.round(cssWidth*dpr));canvas.height=Math.max(1,Math.round(cssHeight*dpr));canvas.style.width=`${cssWidth}px`;canvas.style.height=`${cssHeight}px`;
      const mobile=cssWidth<600;
      const aspect=portrait.image.width/portrait.image.height;
      const targetH=Math.min(cssHeight*(compact?.64:.72),cssWidth*.84/aspect);
      const targetW=targetH*aspect;
      const draw={x:(cssWidth-targetW)/2,y:(cssHeight-targetH)/2,width:targetW,height:targetH};
      const fidelityScale=fidelity==='ultra'?1.5:fidelity==='balanced'?1.25:1;
      const cellWidth=(mobile?2.25:1.85)/(fidelityScale*Math.sqrt(Math.max(.5,settings.intensity)));
      frameData=buildCells(portrait.image,portrait.face,draw,cellWidth,mobile);
      for(const cell of frameData.cells){
        const densityIndex=Math.round(Math.pow(cell.tone,.72)*(glyphs.length-1));
        // Nearby glyph densities add organic texture without changing the sampled image tone.
        const variation=Math.round((hash(cell.seed*811+cell.y*7+cell.x*3)-.5)*3);
        const index=Math.max(0,Math.min(glyphs.length-1,densityIndex+variation));
        cell.glyph=index;
      }
      const layers={base:document.createElement('canvas'),body:document.createElement('canvas'),hair:document.createElement('canvas'),eyes:document.createElement('canvas')};
      for(const layer of Object.values(layers)){layer.width=canvas.width;layer.height=canvas.height;}
      const layerContexts={base:layers.base.getContext('2d'),body:layers.body.getContext('2d'),hair:layers.hair.getContext('2d'),eyes:layers.eyes.getContext('2d')};
      const cellW=frameData.cellWidth,cellH=frameData.rowHeight,fontPx=Math.max(2,cellH*1.02*settings.size);
      for(const layerContext of Object.values(layerContexts))if(layerContext){layerContext.setTransform(dpr,0,0,dpr,0,0);layerContext.font=`${fontPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;layerContext.textAlign='center';layerContext.textBaseline='middle';}
      for(const cell of frameData.cells){
        const layerContext=cell.hair>.5?layerContexts.hair:cell.iris>.12?layerContexts.eyes:cell.body>.5?layerContexts.body:layerContexts.base;
        if(!layerContext)continue;
        const value=Math.round((.45+.55*Math.pow(cell.tone,.72))*255);
        layerContext.globalAlpha=clamp(cell.alpha*settings.brightness);
        layerContext.fillStyle=`rgb(${value},${value},${value})`;
        layerContext.fillText(glyphs[cell.glyph]||' ',cell.x,cell.y,cellW*1.08);
      }
      for(const layerContext of Object.values(layerContexts))if(layerContext)layerContext.globalAlpha=1;
      settledLayers=layers;
      start=performance.now();completeCalled=false;
    };
    const observer=new ResizeObserver(refresh);observer.observe(element);refresh();

    const render=(now:number)=>{
      raf=requestAnimationFrame(render);
      const motionOff=reduced||reducedMotion();
      const elapsedNow=motionOff?ASSEMBLY_TOTAL_SECONDS:(now-start)/1000*Math.max(.35,settings.speed);
      const settled=elapsedNow>=ASSEMBLY_TOTAL_SECONDS;
      const targetInterval=motionOff?100:settled&&!pointer.current.active?1000/60:FRAME_INTERVAL;
      if(now-lastDraw<targetInterval)return;
      lastDraw=now;
      const elapsed=elapsedNow;
      const progress=clamp(elapsed/ASSEMBLY_TOTAL_SECONDS);
      context.setTransform(dpr,0,0,dpr,0,0);
      context.fillStyle='#000';context.fillRect(0,0,cssWidth,cssHeight);
      const p=pointer.current;
      if(p.active&&!motionOff){
        const glow=context.createRadialGradient(p.x,p.y,0,p.x,p.y,92);
        glow.addColorStop(0,`${accent}12`);glow.addColorStop(.38,`${accent}08`);glow.addColorStop(1,'rgba(0,0,0,0)');
        context.fillStyle=glow;context.fillRect(p.x-92,p.y-92,184,184);
      }
      if(!frameData)return;
      if(settled&&settledLayers){
        const p=pointer.current;
        const targetGazeX=p.active?clamp((p.x-cssWidth/2)/(cssWidth*.5),-1,1):0;
        const targetGazeY=p.active?clamp((p.y-cssHeight/2)/(cssHeight*.5),-1,1):0;
        gazeX+=(targetGazeX-gazeX)*.14;gazeY+=(targetGazeY-gazeY)*.14;
        const t=elapsed;
        context.drawImage(settledLayers.base,0,0,cssWidth,cssHeight);
        context.drawImage(settledLayers.body,0,Math.sin(t*.82)*.32,cssWidth,cssHeight);
        context.drawImage(settledLayers.hair,Math.sin(t*.75)*.48,Math.cos(t*.61)*.2,cssWidth,cssHeight);
        context.drawImage(settledLayers.eyes,gazeX*1.25,gazeY*.75,cssWidth,cssHeight);
        if(p.active){
          const {cells}=frameData,cellW=frameData.cellWidth,cellH=frameData.rowHeight;
          context.font=`${Math.max(2,cellH*1.02*settings.size)}px ui-monospace, SFMono-Regular, Menlo, monospace`;context.textAlign='center';context.textBaseline='middle';
          for(const cell of cells){const dx=cell.x-p.x,dy=cell.y-p.y,dist=Math.hypot(dx,dy);if(dist>58)continue;const force=(1-smooth(7,58,dist))*Math.min(2,settings.sensitivity*1.7);const value=Math.round((.45+.55*Math.pow(cell.tone,.72))*255);context.globalAlpha=cell.alpha*settings.brightness*.24;context.fillStyle=`rgb(${value},${value},${value})`;context.fillText(glyphs[cell.glyph]||' ',cell.x+dx/(dist||1)*force,cell.y+dy/(dist||1)*force,cellW*1.08);}
          context.globalAlpha=1;
        }
        if(!completeCalled){completeCalled=true;callbacks.current.onComplete?.();}
        return;
      }
      const {cells}=frameData,cellW=frameData.cellWidth,cellH=frameData.rowHeight;
      const fontPx=Math.max(2,cellH*1.02*settings.size);
      context.font=`${fontPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      context.textAlign='center';context.textBaseline='middle';
      const t=elapsed;
      for(const cell of cells){
        const revealAt=cell.arrival*FLIGHT_SECONDS;
        const travel=clamp((t-revealAt)/.82);
        if(travel<=0)continue;
        const settle=smooth(0,1,travel);
        const flight=1-settle;
        let x=cell.x+(cell.startX-cell.x)*flight*(.72+.18*Math.sin(t*1.8+cell.seed*9));
        let y=cell.y+(cell.startY-cell.y)*flight+Math.sin(t*2.2+cell.seed*15)*flight*3.2;
        if(!motionOff&&progress>.82){
          const breathing=cell.body*Math.sin(t*.82)*.55;
          const hairWave=cell.hair?(Math.sin(t*.75+cell.y*.025+cell.seed*4)*1.05+Math.sin(t*.31+cell.x*.014)*.45):0;
          const gazeX=clamp((p.x-cssWidth/2)/(cssWidth*.5),-1,1),gazeY=clamp((p.y-cssHeight/2)/(cssHeight*.5),-1,1);
          x+=breathing+hairWave;
          x+=gazeX*1.6*cell.iris;
          y+=gazeY*.9*cell.iris;
          if(p.active){
            const dx=cell.x-p.x,dy=cell.y-p.y,dist=Math.hypot(dx,dy),radius=58;
            if(dist<radius){const force=(1-smooth(radius*.12,radius,dist))*Math.min(2.4,settings.sensitivity*2.2)*(p.mode===1?-1:1);x+=dx/(dist||1)*force;y+=dy/(dist||1)*force;}
          }
        }
        const shimmer=motionOff?1:.92+.08*Math.sin(t*1.7+cell.seed*28);
        context.globalAlpha=clamp(cell.alpha*shimmer*settings.brightness*settle);
        const value=Math.round((.45+.55*Math.pow(cell.tone,.72))*255);
        context.fillStyle=`rgb(${value},${value},${value})`;
        const glyph=cell.glyph;
        context.fillText(glyphs[glyph]||' ',x,y,cellW*1.08);
      }
      context.globalAlpha=1;
      if(progress>=1&&!completeCalled){completeCalled=true;callbacks.current.onComplete?.();}
    };
    raf=requestAnimationFrame(render);
    return()=>{cancelAnimationFrame(raf);observer.disconnect();};
  },[portrait,compact,style,fidelity,typographyMode,typographyText,settings.speed,settings.sensitivity,settings.brightness,settings.size,accent,replayKey,reduced]);

  const updatePointer=useCallback((event:React.PointerEvent<HTMLCanvasElement>)=>{const rect=event.currentTarget.getBoundingClientRect();pointer.current.x=event.clientX-rect.left;pointer.current.y=event.clientY-rect.top;pointer.current.active=true;},[]);
  const press=useCallback((event:React.PointerEvent<HTMLCanvasElement>)=>{updatePointer(event);pointer.current.mode=1;event.currentTarget.setPointerCapture?.(event.pointerId);},[updatePointer]);
  const release=useCallback((event:React.PointerEvent<HTMLCanvasElement>)=>{pointer.current.mode=0;if(event.pointerType!=='mouse')pointer.current.active=false;},[]);
  const leave=useCallback(()=>{pointer.current.active=false;pointer.current.mode=0;},[]);
  return <div ref={host} className={`dust-portrait ${className}`} aria-label="Interactive character portrait">
    {!portrait&&!error&&<div className="portrait-loading">gathering the portrait</div>}
    {error&&<div className="portrait-error">Could not isolate the subject. Try another clear portrait photo.</div>}
    <canvas ref={canvasRef} aria-hidden="true" onPointerMove={updatePointer} onPointerDown={press} onPointerUp={release} onPointerLeave={leave}/>
  </div>;
}
