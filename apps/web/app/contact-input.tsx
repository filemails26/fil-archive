import {useEffect,useState} from "react";
import {Combobox,ComboboxContent,ComboboxInput,ComboboxItem,ComboboxList} from "@/components/ui/combobox";

type Contact={name:string,email:string};

export function ContactInput({token,value,onValue,onPick,term,label,placeholder,onCommit}:{
  token:string,value:string,onValue:(value:string)=>void,onPick:(email:string)=>void,
  term:string|null,label:string,placeholder?:string,onCommit?:()=>void
}) {
  const [focused,setFocused]=useState(false);
  const [suggest,setSuggest]=useState(true);
  const [contacts,setContacts]=useState<Contact[]>([]);

  useEffect(()=>{
    setContacts([]);
    if(!focused || term===null || term.trim().length<3) return;
    const abort=new AbortController();
    const timer=setTimeout(()=>{
      fetch("/api/archive?"+new URLSearchParams({contacts:term.trim()}),{
        signal:abort.signal,headers:{Authorization:"Bearer "+token}
      }).then(response=>response.ok?response.json():null).then(data=>{
        if(!abort.signal.aborted && data)setContacts(data.contacts);
      }).catch(()=>{});
    },150);
    return ()=>{clearTimeout(timer);abort.abort();};
  },[token,term,focused]);

  const open=focused && suggest && (term?.trim().length??0)>=3 && contacts.length>0;
  return <div className="contact-input">
    <Combobox items={contacts} filter={null} value={null} inputValue={value} open={open}
      itemToStringLabel={(contact:Contact)=>contact.name || contact.email}
      onOpenChange={next=>{if(!next)setSuggest(false);}}
      onInputValueChange={(next,details)=>{
        if(details.reason!=="input-change")return;
        setSuggest(true);
        onValue(next);
      }}
      onValueChange={(contact:Contact|null)=>{
        if(!contact)return;
        setSuggest(false);
        onPick(contact.email);
      }}>
      <ComboboxInput showTrigger={false} aria-label={label} placeholder={placeholder}
        onFocus={()=>{setFocused(true);setSuggest(true);}}
        onBlur={()=>{setFocused(false);onCommit?.();}}
        onKeyDown={event=>{
          if(event.key==="Enter" && onCommit && !open){event.preventDefault();onCommit();}
        }}/>
      <ComboboxContent className="archive-select-menu">
        <ComboboxList>{(contact:Contact)=><ComboboxItem value={contact} key={contact.email} className="archive-contact-option">
          <span>{contact.name||contact.email}</span>{contact.name && <small>{contact.email}</small>}
        </ComboboxItem>}</ComboboxList>
      </ComboboxContent>
    </Combobox>
  </div>;
}
