"use client";

import {useState} from "react";
import {CalendarDays} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Calendar} from "@/components/ui/calendar";
import {Popover,PopoverContent,PopoverTrigger} from "@/components/ui/popover";

const dateLabel = new Intl.DateTimeFormat("en-GB", {dateStyle:"medium"});

export function DateFilter({label,value,onChange}:{
  label:string;
  value?:string;
  onChange:(value:string)=>void;
}) {
  const [open,setOpen] = useState(false);
  const selected = value ? new Date(value+"T00:00:00") : undefined;
  function select(date:Date|undefined) {
    const format = (value:number) => String(value).padStart(2,"0");
    onChange(date ? [String(date.getFullYear()).padStart(4,"0"),format(date.getMonth()+1),format(date.getDate())].join("-") : "");
    setOpen(false);
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" className="date-filter-trigger"
        aria-label={selected?`${label}, ${dateLabel.format(selected)}`:label}>
        <span>{selected?dateLabel.format(selected):"Pick a date"}</span><CalendarDays size={16}/>
      </Button>
    </PopoverTrigger>
    <PopoverContent className="archive-date-popover" align="start" aria-label={label}>
      <Calendar className="archive-calendar" mode="single" selected={selected} defaultMonth={selected}
        onSelect={select} autoFocus/>
      {selected && <Button type="button" variant="ghost" size="sm" onClick={()=>select(undefined)}>Clear date</Button>}
    </PopoverContent>
  </Popover>;
}
