import lists from "./recognition.json" with { type: "json" };

for(const [key,{ko,en}] of Object.entries(lists)) {
 const items=[...ko,...en];
 if(!items.length || items.some((value)=>!value.trim()))throw new Error("Empty recognition list: "+key);
}

export function terms(key: keyof typeof lists) {
  const { ko, en } = lists[key];
  return [...ko, ...en].join("|");
}

export function quoted(key: keyof typeof lists) {
  const { ko, en } = lists[key];
  return [...ko, ...en].map((phrase) => `"${phrase}"`).join(", ");
}
