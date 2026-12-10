/** Device coordinates exclude the image's letterbox; no host screen coordinates. */
export function framePoint(rect, width, height, clientX, clientY) {
  if (!(width>0 && height>0 && rect.width>0 && rect.height>0)) return null;
  const scale=Math.min(rect.width/width,rect.height/height);
  const w=width*scale,h=height*scale;
  const x=(clientX-rect.left-(rect.width-w)/2)/w;
  const y=(clientY-rect.top-(rect.height-h)/2)/h;
  return x>=0&&x<=1&&y>=0&&y<=1?{x,y}:null;
}

/** Fit native artwork without clipping it; only the screen rectangle accepts input. */
export function deviceLayout(appearance, available, frame) {
  if (!appearance || !available || !frame) return null;
  const {width, height, screen} = appearance;
  if (!screen || ![width,height,screen.width,screen.height,available.width,available.height,frame.width,frame.height].every(v=>Number.isFinite(v)&&v>0)) return null;
  if (![screen.x,screen.y,screen.radius].every(v=>Number.isFinite(v)&&v>=0) || screen.x+screen.width>width || screen.y+screen.height>height) return null;
  // A changed orientation must not stretch the framebuffer into an unrelated cutout.
  if (Math.abs(screen.width/screen.height - frame.width/frame.height)>0.02) return null;
  const scale=Math.min(available.width/width,available.height/height);
  return {width:width*scale,height:height*scale,screen:{left:screen.x*scale,top:screen.y*scale,width:screen.width*scale,height:screen.height*scale,borderRadius:screen.radius*scale}};
}
