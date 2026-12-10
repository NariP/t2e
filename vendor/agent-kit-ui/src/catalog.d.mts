export interface ComponentDefinition {desc:string;props:Record<string,unknown>;required?:string[];children?:boolean}
export function catalogSchema(catalog:Record<string,ComponentDefinition>,options?:{maxItems?:number;maxChildren?:number}):Record<string,unknown>;
export function catalogGuide(catalog:Record<string,ComponentDefinition>,format:(name:string,definition:ComponentDefinition)=>string):string;
