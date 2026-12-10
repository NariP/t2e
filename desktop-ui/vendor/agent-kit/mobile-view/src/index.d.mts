export function framePoint(rect:{left:number;top:number;width:number;height:number},width:number,height:number,clientX:number,clientY:number):{x:number;y:number}|null;
export type DeviceAppearance={source:string;image:string;width:number;height:number;screen:{x:number;y:number;width:number;height:number;radius:number}};
export function deviceLayout(appearance:DeviceAppearance|null,available:{width:number;height:number},frame:{width:number;height:number}|null):{width:number;height:number;screen:{left:number;top:number;width:number;height:number;borderRadius:number}}|null;
