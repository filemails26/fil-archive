import {Collapsible,CollapsibleContent,CollapsibleTrigger} from "@/components/ui/collapsible";
import {Button} from "@/components/ui/button";
import {Quote} from "lucide-react";
import Markdown from "react-markdown";
import {useState, type ReactNode} from "react";

export function emailPreview(text:string) {
  const plain=text.replace(/\\[rn]|\s+/g," ")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g,"$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g,"$2")
    .replace(/(\*|_)([^*_]+)\1/g,"$2")
    .trim();
  return plain.length>160 ? plain.slice(0,160).trimEnd()+"…" : plain;
}

function QuoteBranch({children}:{children:ReactNode}) {
  const [open,setOpen]=useState(true);
  return <blockquote className="quote-branch">
    <Button variant="outline" type="button" className="quote-rail" aria-expanded={open}
      aria-label={open?"Collapse quoted reply":"Expand quoted reply"} onClick={()=>setOpen(!open)}/>
    {open ? children : <Button variant="outline" type="button" className="quote-reopen" onClick={()=>setOpen(true)}>Show quoted reply</Button>}
  </blockquote>;
}

export function EmailBody({text}:{text:string}) {
  const start=text.search(/^(?:On [^\n]{1,500} wrote:\s*$|[- ]{2,}Original Message[- ]{2,}\s*$)/im);
  const sections=start<0 ? text.split(/((?:^>[^\n]*(?:\n|$))+)/gm) : [text.slice(0,start),text.slice(start)];
  return <div className="body">{sections.map((section,i)=>{
    if(!section.trim()) return null;
    const rendered=<Markdown skipHtml components={{img:()=>null,blockquote:({children})=><QuoteBranch>{children}</QuoteBranch>,a:({href,children})=><a href={href} target="_blank" rel="noreferrer">{children}</a>}}>{section}</Markdown>;
    return i%2 ? <Collapsible className="quoted-history" key={i}><CollapsibleTrigger asChild><Button variant="ghost" className="quoted-trigger"><Quote size={15}/> Quoted text</Button></CollapsibleTrigger><CollapsibleContent>{rendered}</CollapsibleContent></Collapsible> : <div key={i}>{rendered}</div>;
  })}</div>;
}

export function FileLink({id,name}:{id:string,name:string}) {
  const [preview,setPreview]=useState(false);
  const type=name.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase();
  return <div className="file">{type && <small>{type}</small>}
    <a href={"https://drive.google.com/open?id="+encodeURIComponent(id)} target="_blank" rel="noreferrer">{name}</a>
    <Button variant="outline" aria-expanded={preview} onClick={()=>setPreview(!preview)}>{preview?"Hide preview":"Preview"}</Button>
    {preview && <iframe title={name} loading="lazy" src={"https://drive.google.com/file/d/"+encodeURIComponent(id)+"/preview"}/>}
  </div>;
}
