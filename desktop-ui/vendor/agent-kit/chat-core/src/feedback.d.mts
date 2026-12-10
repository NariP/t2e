export interface Reaction {key:string;emoji:string;label:string;good:boolean}
export function selectedReactions<T extends Reaction>(catalog:readonly T[],keys:string[]):T[];
export function scoreReactions(catalog:readonly Reaction[],keys:string[]):number;
export function describeReactions(catalog:readonly Reaction[],keys:string[],separator?:string):string;
export function toggleReaction(catalog:readonly Reaction[],selected:string[],key:string):{keys:string[];askForCorrection:boolean};
export function retirementCandidates<T>(lessons:T[],options:{limit?:number;isProtected:(item:T)=>boolean}):T[];
export function normalizeReflection<K>(value:unknown,knownIds:K[]):{add:{text:string;evidence:string}[];retire:K[];changed:string};

export function normalizeFeedback(catalog:readonly Reaction[],value:unknown):{keys:string[];note:string;score:number};
