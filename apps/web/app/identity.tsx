"use client";
import {Button} from "@/components/ui/button";
import {HoverCard,HoverCardTrigger,HoverCardContent} from "@/components/ui/hover-card";
import {useState} from "react";

export function displayName(name:string|undefined,address:string) {
  return name?.trim() || address.split("@")[0].replace(/[._-]+/g," ") || "Unknown sender";
}
export function Person({name,address}:{name?:string,address:string}) {
  const [visible,setVisible]=useState(false);
  return <HoverCard open={visible} onOpenChange={setVisible} openDelay={150}>
    <HoverCardTrigger asChild><Button variant="outline" className="person" onClick={()=>setVisible(!visible)}
      onFocus={()=>setVisible(true)} onBlur={()=>setVisible(false)}>{displayName(name,address)}</Button></HoverCardTrigger>
    <HoverCardContent sideOffset={5} className="address-pop" onPointerDownOutside={()=>setVisible(false)}>{address}</HoverCardContent>
  </HoverCard>;
}
export function DateLabel({value}:{value:string}) {
  const instant=new Date(value);
  const now=new Date();
  const yesterday=new Date(now);
  yesterday.setDate(now.getDate()-1);
  const options:Intl.DateTimeFormatOptions = { day:"numeric",month:"short",
    ...(instant.getFullYear()!==now.getFullYear()?{year:"numeric" as const}:{}) };
  const clock=instant.toLocaleTimeString("en-IN",{hour:"numeric",minute:"2-digit"});
  const label=instant.toDateString()===now.toDateString()?clock:
    instant.toDateString()===yesterday.toDateString()?"Yesterday":instant.toLocaleDateString("en-GB",options);
  return <time dateTime={value} title={instant.toLocaleDateString("en-GB",{dateStyle:"long"})+" · "+clock}>{label}</time>;
}
