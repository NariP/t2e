const channel="t2e.youtube.v1";
const send=(op,fields={})=>parent.postMessage({channel,op,...fields},"*");
function control(text,fn){
  const b=document.createElement("button");b.type="button";b.textContent=text;b.addEventListener("click",fn);return b;
}
const select=document.querySelector("select[name='playlist']");
window.addEventListener("message",event=>{
  if(event.source!==parent || event.data?.channel!==channel || event.data.op!=="state")return;
  const {lists,notice}=event.data;
  if(!Array.isArray(lists))return;
  const container=document.querySelector("#collections");container.replaceChildren();
  const last=select.value;
  select.replaceChildren();
  for(const item of lists){
    const section=document.createElement("section");
    const name=document.createElement("h3");name.textContent=item.name;section.append(name);
    if(item.remote || item.tracks.length) section.append(control("Play playlist",()=>send("play",{id:item.id})));
    for(const [index,track] of item.tracks.entries())section.append(control(track.title,()=>send("play",{id:item.id,index})));
    section.append(control("Delete playlist",()=>send("remove",{id:item.id})));
    container.append(section);
    const option=document.createElement("option");option.value=item.id;option.textContent=item.name;select.append(option);
  }
  if(lists.some(item=>item.id===last))select.value=last;
  document.querySelector("#status").textContent=notice??"";
});
for(const form of document.querySelectorAll("form")){
  form.addEventListener("submit",e=>{e.preventDefault();const data=Object.fromEntries(new FormData(form));send(form.id,data);});
}
send("ready");
