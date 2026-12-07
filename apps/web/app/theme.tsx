"use client";
import {Button} from "@/components/ui/button";
import {Monitor,Moon,Sun} from "lucide-react";
import {useState,useEffect} from "react";
export default function Theme() {
  const [mode,setMode]=useState("system");
  useEffect(()=>{setMode(localStorage.getItem("archive-theme") || "system");},[]);
  useEffect(()=>{document.documentElement.dataset.theme=mode;},[mode]);
  return <div className="theme-controls" role="group" aria-label="Color theme">
    {([{value:"system",label:"System theme",Icon:Monitor},{value:"light",label:"Light mode",Icon:Sun},{value:"dark",label:"Dark mode",Icon:Moon}]).map(({value,label,Icon})=>
      <Button variant="outline" key={value} className="icon-control" title={label} aria-label={label} aria-pressed={mode===value}
        onClick={()=>{setMode(value);localStorage.setItem("archive-theme",value);}}><Icon size={17}/></Button>)}
  </div>;
}
