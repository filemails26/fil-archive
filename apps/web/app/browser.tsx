"use client";
import {Archive,MessagesSquare,Send,Inbox,Files,Paperclip,UsersRound,Tags,SlidersHorizontal,Search,ChevronLeft,ChevronRight,ChevronsLeft,ChevronsRight,Star,Flag,Plus,X,Ellipsis,Palette,Trash2,Maximize2,Minimize2,ChevronDown} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Checkbox} from "@/components/ui/checkbox";
import {Dialog,DialogContent,DialogTitle} from "@/components/ui/dialog";
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from "@/components/ui/select";
import {DateFilter} from "./date-filter";
import {ContactInput} from "./contact-input";
import {Person,DateLabel,displayName} from "./identity";
import {Skeleton} from "@/components/ui/skeleton";
import {EmailBody,FileLink,emailPreview} from "./reader";
import {useEffect,useState} from "react";
import {type Filters,format,parse,scopes} from "../lib/query";

function ArchiveSelect({label,value,options,onChange}:{label:string,value:string,options:[string,string][],onChange:(value:string)=>void}) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label}><SelectValue/></SelectTrigger>
    <SelectContent className="archive-select-menu" position="popper">
      {options.map(([key,name])=><SelectItem value={key} key={key}>{name}</SelectItem>)}
    </SelectContent>
  </Select>;
}

type Row = {starred?:boolean,important?:boolean,collection_names?:string[],sender_name?:string,contact_name?:string,thread_count:number,thread_files:boolean,kind:string,id:string,thread_id:string|null,title:string,sender:string|null,date:string|null,
  preview:string,has_attachment:boolean,drive_id:string|null};
type Message = {sender_name?:string,participants:[string,string,string][],id:string,subject:string,sender:string,received_at:string,body:string,
  attachments:{id:string,name:string,inline:boolean,mime_type:string,drive_id:string|null,drive_account:string|null}[],
  drive_links:{source_url:string,drive_id:string|null}[]};
const driveUrl = (id:string) => "https://drive.google.com/open?id="+encodeURIComponent(id);
function AddressFilter({label,value,token,onChange}:{label:string,value:string,token:string,onChange:(email:string)=>void}) {
  const [draft,setDraft]=useState(value);
  return <Label>{label}
    <ContactInput token={token} label={label} value={draft} term={draft} onValue={setDraft} onPick={onChange}
      onCommit={()=>{if(draft.trim()!==value)onChange(draft.trim());}}/>
  </Label>;
}

export default function Browser({token}:{token:string}) {
  const [showFilters,setShowFilters]=useState(false);
  const [showLibrary,setShowLibrary]=useState(false);
  const [draft,setDraft] = useState("");
  const [active,setActive] = useState({words:"",filters:{} as Filters});
  const [view,setView]=useState("all");
  const [total,setTotal]=useState(0);
  const [grouped,setGrouped]=useState(false);
  const [collections,setCollections]=useState<{name:string,color:string}[]>([]);
  const [tagStatus,setTagStatus] = useState("");
  const [collectionVersion,setCollectionVersion] = useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    fetch("/api/archive?collections=1",{headers:{Authorization:"Bearer "+token},signal:abort.signal})
      .then(r=>r.ok?r.json():null).then(data=>{if(data)setCollections(data.collections);}).catch(()=>{});
    return ()=>abort.abort();
  },[token,collectionVersion]);

  const [page,setPage] = useState(1);
  const [pageInput,setPageInput]=useState("1");
  const [markPending,setMarkPending]=useState<Record<string,boolean>>({});
  useEffect(()=>setPageInput(String(page)),[page]);
  const [rows,setRows] = useState<Row[]>([]);
  const [next,setNext] = useState(false);
  const [error,setError] = useState("");
  const [expanded,setExpanded]=useState(false);
  const [messageLoading,setMessageLoading]=useState(false);
  const [opened,setOpened]=useState<Record<string,boolean>>({});
  const [loading,setLoading] = useState(true);
  const [selected,setSelected] = useState<Row|null>(null);
  const [messages,setMessages] = useState<Message[]>([]);
  const [newCollection,setNewCollection]=useState("");
  const [editor,setEditor]=useState<{action:"create"|"color"|"delete",name:string}|null>(null);
  const [color,setColor]=useState("teal");
  const [editorError,setEditorError]=useState("");
  const [savingCollection,setSavingCollection]=useState(false);

  const [sort,setSort]=useState("");
  const [checked,setChecked]=useState<Row[]>([]);
  const [allMatching,setAllMatching]=useState(false);
  const [busy,setBusy]=useState(false);

  const [notice,setNotice] = useState("");
  const query = format(active.words,active.filters);
  const focusedMessage = selected?.kind === "attachment" ? selected.id.split(":")[0] : selected?.id;

  useEffect(()=>{
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const params = new URLSearchParams({q:query,page:String(page),view,...(sort?{sort}:{})});
    fetch("/api/archive?"+params,{signal:controller.signal,headers:{Authorization:"Bearer "+token}})
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Search failed.");
        setRows(data.rows); setTotal(data.total); setGrouped(data.grouped);
        setNext(data.next);
        setNotice(data.notice ?? "");
      })
      .catch(error=>{ if (!controller.signal.aborted) setError(error.message); })
      .finally(()=>{ if (!controller.signal.aborted) setLoading(false); });
    return ()=>controller.abort();
  },[query,page,token,view,sort,collectionVersion]);

  useEffect(()=>{
    if (!selected?.thread_id) return;
    setMessageLoading(true);
    const controller = new AbortController();
    fetch("/api/archive?"+new URLSearchParams({thread:selected.thread_id}),
      {signal:controller.signal,headers:{Authorization:"Bearer "+token}})
      .then(async response=>{
        if (!response.ok) throw new Error("Unable to open this conversation.");
        setMessages((await response.json()).messages);
      })
      .catch(error=>{ if (!controller.signal.aborted) setError(error.message); })
      .finally(()=>{if(!controller.signal.aborted)setMessageLoading(false);});
    return ()=>controller.abort();
  },[selected,token]);

  useEffect(()=>{
    if (messages.length && focusedMessage)
      document.getElementById("message-"+focusedMessage)?.scrollIntoView({block:"nearest"});
  },[messages,focusedMessage]);

  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if(document.querySelector("[role=dialog][data-state=open]")) return;
      if(e.ctrlKey || e.altKey || e.metaKey) return;
      if(e.key==="Escape"){setExpanded(false);setSelected(null);setShowFilters(false);return;}
      if((e.target as HTMLElement)?.closest("input,select,textarea,[contenteditable=true]")) return;
      if(e.key==="/"){e.preventDefault();document.querySelector<HTMLInputElement>(".search input")?.focus();}
      if(e.key==="j" || e.key==="k"){
        const buttons=Array.from(document.querySelectorAll<HTMLButtonElement>(".result .title"));
        const index=buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[Math.max(0,Math.min(buttons.length-1,index+(e.key==="j"?1:-1)))]?.focus();
      }
    }
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  },[]);

  function update(words:string,filters:Filters) {
    setError("");
    setDraft(format(words,filters));
    setActive({words,filters});
    setPage(1);
    setChecked([]);
    setAllMatching(false);
    setExpanded(false);
    setSelected(null);
  }
  function setFilter(key:keyof Filters,value:string) {
    const filters = {...active.filters,[key]:value};
    if (!value) delete filters[key];
    update(active.words,filters);
  }
  function open(row:Row) {
    setMessages([]);
    setMessageLoading(Boolean(row.thread_id));
    setOpened({});
    setTagStatus("");
    setSelected(row);
  }
  const assignable=(row:Row)=>Boolean(row.thread_id || row.kind==="document");
  const candidates=rows.filter(assignable);
  const isChecked=(row:Row)=>allMatching || checked.some(item=>item.id===row.id && item.kind===row.kind);
  const pageChecked=candidates.length>0 && candidates.every(isChecked);
  function toggle(row:Row) {
    setAllMatching(false);
    setChecked(items=>isChecked(row) ? items.filter(item=>item.id!==row.id || item.kind!==row.kind) : [...items,row]);
  }
  function togglePage() {
    setAllMatching(false);
    setChecked(items=>pageChecked ? items.filter(item=>!candidates.some(row=>row.id===item.id && row.kind===item.kind))
      : [...items,...candidates.filter(row=>!isChecked(row))]);
  }
  async function saveCollection(data:object) {
    const response=await fetch("/api/archive",{method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(data)});
    if (!response.ok) throw new Error((await response.json()).error ?? "Could not save collection.");
  }
  function editCollection(action:"create"|"color"|"delete",name="",initialColor="teal") {
    setNewCollection(name);
    setColor(initialColor);
    setEditorError("");
    setEditor({action,name});
  }
  async function submitCollection() {
    if (!editor) return;
    setSavingCollection(true);
    setEditorError("");
    try {
      await saveCollection({action:editor.action,name:editor.action==="create"?newCollection:editor.name,color});
      if (editor.action==="delete" && active.filters.tag===editor.name) setFilter("tag","");
      setCollectionVersion(version=>version+1);
      setEditor(null);
    } catch(error) {setEditorError((error as Error).message);}
    finally {setSavingCollection(false);}
  }
  const [picker,setPicker]=useState<{row?:Row,changes:Record<string,boolean>}|null>(null);
  const [labelSearch,setLabelSearch]=useState("");
  const [pickerError,setPickerError]=useState("");
  const [pickerName,setPickerName]=useState<string|null>(null);

  function openPicker(row?:Row) {
    setPickerName(null);
    setLabelSearch("");
    setPickerError("");
    setPicker({row,changes:{}});
  }
  async function createPickerCollection() {
    const name=pickerName?.trim();
    if(!name || !picker) return;
    setBusy(true);
    setPickerError("");
    try {
      await saveCollection({action:"create",name});
      setCollections(items=>[...items,{name,color:"teal"}].sort((a,b)=>a.name.localeCompare(b.name)));
      setPicker({...picker,changes:{...picker.changes,[name]:true}});
      setLabelSearch("");
      setPickerName(null);
    } catch(error) {setPickerError((error as Error).message);}
    finally {setBusy(false);}
  }
  async function applyCollections() {
    if (!picker) return;
    setBusy(true);
    setPickerError("");
    try {
      let items=picker.row?[picker.row]:checked;
      if (!picker.row && allMatching) {
        items=[];
        let batch=1;
        for (;;) {
          const params=new URLSearchParams({q:query,view,page:String(batch++),...(sort?{sort}:{})});
          const response=await fetch("/api/archive?"+params,{headers:{Authorization:"Bearer "+token}});
          if (!response.ok) throw new Error("Could not load the matching results.");
          const data=await response.json();
          items.push(...(data.rows as Row[]).filter(assignable));
          if(!data.next) break;
        }
      }
      const targets=items.map(row=>({kind:row.thread_id?"thread":"document",id:row.thread_id??row.id}));
      for(const [name,add] of Object.entries(picker.changes))await saveCollection({name,targets,remove:!add});
      setCollectionVersion(version=>version+1);
      setTagStatus("Collections updated");
      if(!picker.row){setChecked([]);setAllMatching(false);}
      setPicker(null);
    } catch(error) {setPickerError((error as Error).message);}
    finally {setBusy(false);}
  }
  async function markEmail(row:Row,mark:"starred"|"important") {
    const key=row.id+mark;
    setMarkPending(pending=>({...pending,[key]:true}));
    try {
      const value=!row[mark];
      await saveCollection({action:"mark",id:row.id,mark,value});
      setRows(items=>items.map(item=>item.id===row.id && item.kind==="email"?{...item,[mark]:value}:item));
      if(view===mark) {
        if(rows.length===1 && page>1)setPage(page-1);
        setCollectionVersion(version=>version+1);
      }
    } catch(error) {setError((error as Error).message);}
    finally {setMarkPending(pending=>({...pending,[key]:false}));}
  }
  const pageCount=Math.max(1,Math.ceil(total/50));
  const destinations = [
    {id:"all",scope:"emails",label:"Conversations",icon:MessagesSquare},
    {id:"sent",scope:"emails",label:"Sent by me",icon:Send},
    {id:"received",scope:"emails",label:"Received",icon:Inbox},
    {id:"starred",scope:"emails",label:"Starred",icon:Star},
    {id:"important",scope:"emails",label:"Important",icon:Flag},
    {id:"documents",scope:"documents",label:"Documents",icon:Files},
    {id:"attachments",scope:"attachments",label:"Attachments",icon:Paperclip},
    {id:"contacts",scope:"contacts",label:"Contacts",icon:UsersRound}];
  const current=destinations.find(d=>d.scope===(active.filters.in??"emails") && (d.scope!=="emails" || d.id===view));
  const contactToken=/(?:^|\s)(from|sent|to):(?:"([^"]*)"|([^\s"]*))$/i.exec(draft);
  const filterChips=Object.entries(active.filters);
  const heading=active.filters.tag || (active.words?"Search results":current?.label??"Search results");
  return <div className="studio"><aside className="rail" data-mobile-open={showLibrary}>
    <Button type="button" variant="ghost" className="mobile-library-toggle"
      aria-expanded={showLibrary} aria-controls="archive-library"
      onClick={()=>setShowLibrary(!showLibrary)}>
      <Archive size={16}/> Browse archive <ChevronDown size={15}/>
    </Button>
    <div id="archive-library" className="library-links">
    <div className="rail-label"><Archive size={16}/> Library</div>
    {destinations.map(({id,scope,label,icon:Icon})=><Button type="button" key={id}
      className={scope==="emails" && id!=="all"?"conversation-child":undefined}
      aria-current={current?.id===id && !active.filters.tag?"page":undefined}
      onClick={()=>{setShowLibrary(false);setView(scope==="emails"?id:"all");update("",{in:scope});}}><Icon size={17}/>{label}</Button>)}
    <div className="rail-label"><Tags size={16}/> Collections
      <Button type="button" className="collection-create" title="New collection" aria-label="New collection" onClick={()=>editCollection("create")}><Plus size={16}/></Button>
    </div>
    {collections.map(({name,color})=><div className="collection-row" key={name}>
      <Button type="button" aria-current={active.filters.tag===name?"page":undefined}
        onClick={()=>{setShowLibrary(false);setView("all");update("",{in:"everything",tag:name});}}><span className={"collection-dot color-"+color}/><span>{name}</span></Button>
      <Button type="button" className="icon-control manage-collection" aria-label={"Manage "+name} title={"Manage "+name}
        onClick={()=>editCollection("color",name,color)}><Ellipsis size={16}/></Button>
    </div>)}
    <Dialog open={Boolean(editor)} onOpenChange={open=>{if(!open && !savingCollection)setEditor(null);}}>
    <DialogContent showCloseButton={false} className="collection-dialog" aria-describedby={undefined}
      onEscapeKeyDown={e=>{if(savingCollection)e.preventDefault();}}
      onPointerDownOutside={e=>{if(savingCollection)e.preventDefault();}}>
      {editor && <form onSubmit={e=>{e.preventDefault();void submitCollection();}}>
        <DialogTitle>{editor.action==="create"?"New collection":editor.action==="color"?editor.name:"Delete collection?"}</DialogTitle>
        {editor.action==="create" && <Label>Name<Input autoFocus required maxLength={100} value={newCollection} onChange={e=>setNewCollection(e.target.value)}/></Label>}
        {editor.action==="delete" ? <p>Remove “{editor.name}” and its assignments? Emails and files will stay in the archive.</p> :
          <fieldset><legend>Color</legend><div className="swatches">
            {["teal","amber","violet","rose","blue"].map(value=><Button type="button" key={value}
              aria-label={value} title={value} aria-pressed={color===value}
              className={"swatch color-"+value} onClick={()=>setColor(value)}/>)}
          </div></fieldset>}
        {editorError && <p role="alert">{editorError}</p>}
        <div className="dialog-actions">
          {editor.action==="color" && <Button type="button" className="delete-link" disabled={savingCollection}
            onClick={()=>editCollection("delete",editor.name,color)}><Trash2 size={15}/> Delete</Button>}
          <Button type="button" disabled={savingCollection} onClick={()=>setEditor(null)}>Cancel</Button>
          <Button type="submit" className={editor.action==="delete"?"danger-action":"primary-action"} disabled={savingCollection}>
            {editor.action==="create"?"Create collection":editor.action==="color"?"Save color":"Delete collection"}</Button>
        </div>
      </form>}
    </DialogContent></Dialog>
    </div></aside>
    <Dialog open={Boolean(picker)} onOpenChange={open=>{if(!open && !busy)setPicker(null);}}>
    <DialogContent showCloseButton={false} className="collection-dialog collection-picker" aria-describedby={undefined}
      onEscapeKeyDown={e=>{if(busy)e.preventDefault();}}
      onPointerDownOutside={e=>{if(busy)e.preventDefault();}}>
      {picker && <form onSubmit={e=>{e.preventDefault();void (pickerName===null?applyCollections():createPickerCollection());}}>
        <DialogTitle>Collections</DialogTitle>
        <Label className="label-search"><Search size={16}/><Input aria-label="Search collections" autoFocus placeholder="Find a collection"
          value={labelSearch} onChange={e=>setLabelSearch(e.target.value)}/></Label>
        <div className="label-options">
          {collections.filter(({name})=>name.toLowerCase().includes(labelSearch.trim().toLowerCase())).map(({name,color})=>{
            const items=picker.row?[picker.row]:checked;
            const count=items.filter(row=>row.collection_names?.includes(name)).length;
            const changed=Object.hasOwn(picker.changes,name);
            const mixed=!changed && ((!picker.row && allMatching) || (count>0 && count<items.length));
            return <Label key={name} className="label-option">
              <Checkbox checked={mixed?"indeterminate":changed?picker.changes[name]:count>0 && count===items.length}
                disabled={busy} onCheckedChange={checked=>setPicker({...picker,changes:{...picker.changes,[name]:checked===true}})}/>
              <span className={"collection-dot color-"+color}/><span>{name}</span>
            </Label>;
          })}
          {!collections.some(({name})=>name.toLowerCase().includes(labelSearch.trim().toLowerCase())) && <p>No matching collections.</p>}
        </div>
        {pickerName===null ?
          <Button type="button" className="picker-create" disabled={busy} onClick={()=>setPickerName(labelSearch.trim())}><Plus size={16}/> Create new</Button> :
          <Label className="picker-name">Collection name<Input autoFocus required maxLength={100}
            value={pickerName} onChange={e=>setPickerName(e.target.value)}/></Label>}
        {pickerError && <p role="alert">{pickerError}</p>}
        <div className="dialog-actions">
          <Button type="button" disabled={busy} onClick={()=>pickerName===null?setPicker(null):setPickerName(null)}>Cancel</Button>
          <Button type="submit" className="primary-action" disabled={busy||(pickerName===null?!Object.keys(picker.changes).length:!pickerName.trim())}>
            {pickerName===null?"Apply":"Create"}</Button>
        </div>
      </form>}
    </DialogContent></Dialog>
    <div className="catalog"><h2 className="catalog-heading">{heading}</h2>
    <form className="search" onSubmit={event=>{
      event.preventDefault();
      try { const parsed=parse(draft); update(parsed.words,parsed.filters); }
      catch (error) {setError((error as Error).message);}
    }}>
      <ContactInput token={token} value={draft} onValue={setDraft} label="Search archive"
        placeholder="Search the archive or enter from:alex@example.com"
        term={contactToken?(contactToken[2]??contactToken[3]??""):null}
        onPick={email=>{
          if(!contactToken)return;
          const prefix=draft.slice(0,contactToken.index);
          setDraft([prefix.trimEnd(),contactToken[1]+':"'+email+'"'].filter(Boolean).join(" ")+" ");
        }}/>
      <Button type="submit" className="icon-control" aria-label="Search" title="Search"><Search size={19}/><span className="search-button-label">Search</span></Button>
    </form>
    <div className="sticky-archive-controls">
    <div className="list-toolbar">
      {!!candidates.length && <div className="selection-tools">
        <Label className="selection-label" title="Select page"><Checkbox aria-label="Select page" checked={!pageChecked && candidates.some(isChecked)?"indeterminate":pageChecked}
          disabled={busy||loading} onCheckedChange={togglePage}/></Label>
        {(allMatching || checked.length>0) && <>
          <span aria-live="polite">{allMatching?"All selected":checked.length+" selected"}</span>
          <Button type="button" className="icon-control" aria-label="Organize selection" title="Organize selection" onClick={()=>openPicker()}><Tags size={17}/></Button>
          <Button type="button" className="icon-control" title="Clear selection" aria-label="Clear selection" disabled={busy}
            onClick={()=>{setChecked([]);setAllMatching(false);}}><X size={17}/></Button>
        </>}
      </div>}
      <Button type="button" className="filter-toggle" aria-expanded={showFilters} aria-controls="archive-filters" onClick={()=>setShowFilters(!showFilters)}><SlidersHorizontal size={15}/> Filters</Button>
      <Label className="sort-label">Sort <ArchiveSelect label="Sort" value={sort || (active.filters.in==="contacts"?"az":"recent")}
        onChange={value=>{setSort(value);setPage(1);}} options={[
          ["recent","Newest first"],["oldest","Oldest first"],["az","A to Z"],["za","Z to A"]
        ]}/></Label>
    <nav className="archive-pagination" aria-label="Pagination">
      <span>{total?((page-1)*50+1)+"–"+Math.min(page*50,total)+" of "+total.toLocaleString():"0 results"}</span>
      <Button type="button" className="icon-control" disabled={loading||page===1} aria-label="First page" title="First page" onClick={()=>setPage(1)}><ChevronsLeft size={17}/></Button>
      <Button type="button" className="icon-control" disabled={loading||page===1} aria-label="Previous page" title="Previous page" onClick={()=>setPage(page-1)}><ChevronLeft size={17}/></Button>
      <form onSubmit={event=>{
        event.preventDefault();
        const target=Number(pageInput);
        if(Number.isInteger(target) && target>=1 && target<=pageCount)setPage(target);
        else setPageInput(String(page));
      }}><Input aria-label="Page number" type="number" min={1} max={pageCount} required value={pageInput}
        disabled={loading} onChange={e=>setPageInput(e.target.value)}
        onBlur={()=>setPageInput(String(page))}/><span> / {pageCount}</span></form>
      <Button type="button" className="icon-control" disabled={loading||!next} aria-label="Next page" title="Next page" onClick={()=>setPage(page+1)}><ChevronRight size={17}/></Button>
      <Button type="button" className="icon-control" disabled={loading||!next} aria-label="Last page" title="Last page" onClick={()=>setPage(pageCount)}><ChevronsRight size={17}/></Button>
    </nav>
    </div>
    {(filterChips.length>0 || active.words) && <div className="active-filters" aria-label="Active filters">{filterChips.map(([key,value])=>
      <Button type="button" className="filter-chip" key={key} aria-label={"Remove "+key+" filter"} onClick={()=>setFilter(key as keyof Filters,"")}>
        <span>{key==="in"?"In":key}</span> {value}<X size={13}/></Button>)}
      {active.words && <Button type="button" className="filter-chip" aria-label="Remove search query" onClick={()=>update("",active.filters)}>
        <span>Search</span> {active.words}<X size={13}/></Button>}
      <Button type="button" className="clear-filters" onClick={()=>update("",{})}>Clear</Button>
    </div>}
    <section id="archive-filters" hidden={!showFilters} className="filters" aria-label="Filters">
      <Label>Scope<ArchiveSelect label="Scope" value={active.filters.in??"emails"} onChange={value=>setFilter("in",value)}
        options={scopes.map(scope=>[scope,scope[0].toUpperCase()+scope.slice(1)])}/></Label>
      {(["from","to"] as const).map(key=><AddressFilter key={key+String(active.filters[key])}
        label={key==="from"?"Sender":"Recipient"} value={active.filters[key]??""} token={token}
        onChange={email=>setFilter(key,email)}/>)}
      <div className="date-filter"><span>From date</span><DateFilter label="From date" value={active.filters.after}
        onChange={value=>setFilter("after",value)}/></div>
      <div className="date-filter"><span>Before date</span><DateFilter label="Before date" value={active.filters.before}
        onChange={value=>setFilter("before",value)}/></div>
      <Label>Tag<Input key={active.filters.tag??""} defaultValue={active.filters.tag??""}
        onBlur={event=>{if(event.target.value!==(active.filters.tag??""))setFilter("tag",event.target.value);}}
        onKeyDown={event=>{if(event.key==="Enter")event.currentTarget.blur();}}/></Label>
      <Label>File type<ArchiveSelect label="File type" value={active.filters.type||"any"} onChange={value=>setFilter("type",value==="any"?"":value)}
        options={[["any","Any type"],...Array.from(new Set(["pdf","docx","xlsx","pptx","csv","zip",...(active.filters.type?[active.filters.type]:[])])).map((type):[string,string]=>[type,type.toUpperCase()])]}/></Label>
      <Label>Attachments<ArchiveSelect label="Attachments" value={active.filters.has||"any"} onChange={value=>setFilter("has",value==="any"?"":value)}
        options={[["any","Any"],["attachment","Has attachments"],["none","None"]]}/></Label>
    </section>
    </div>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {pageChecked && total>50 && <div className="selection-banner">
      <span>{allMatching?`All ${total.toLocaleString()} matching results selected`:"This page is selected"}</span>
      {!allMatching && <Button type="button" disabled={busy||loading} onClick={()=>setAllMatching(true)}>Select all {total.toLocaleString()} results</Button>}
    </div>}
    {tagStatus && <p role="status">{tagStatus}</p>}
    <div className={selected?"workspace split":"workspace"}>
    <section aria-label="Search results" aria-busy={loading}>
    {loading ? Array.from({length:rows.length || 8},(_,n)=><div key={n} className="result row-placeholder" aria-hidden="true"><Skeleton className="placeholder-avatar"/><div><Skeleton className="placeholder-name"/><Skeleton className="placeholder-subject"/><Skeleton className="placeholder-preview"/></div><Skeleton className="placeholder-date"/></div>) : <>
      {!rows.length && !error && <p className="empty-results">{active.filters.tag?"Nothing in this collection yet.":"No matching records."}</p>}
      {rows.map(row=>{
        const name=displayName(row.sender_name||row.contact_name,row.sender??"");
        return <article className="result" key={row.kind+row.id} data-selected={selected?.id===row.id}>
          {assignable(row) ? <Label className="row-select"><Checkbox aria-label={"Select "+(row.title||"item")}
            checked={isChecked(row)} disabled={busy||allMatching} onCheckedChange={()=>toggle(row)}/></Label> : <span/>}
          <span className="monogram" aria-hidden>{row.kind==="email"?name.slice(0,1).toUpperCase():<Files size={17}/>}</span>
          <div className="row-main"><div className="byline">{row.sender?<Person name={name} address={row.sender}/>:row.kind}
          {grouped && Number(row.thread_count)>1 && <small>{row.thread_count}</small>}</div>
          <Button type="button" className="title" onClick={()=>row.kind==="contact"?update("",{in:"emails",with:row.id}):open(row)}>{row.title||"(No subject)"}</Button>
          <p>{row.preview}</p></div><div className="row-end">{row.date && <DateLabel value={row.date}/>}
          {(grouped?row.thread_files:row.has_attachment) && <Paperclip size={15} aria-label="Has files"/>}
          {row.kind==="email" && <div className="email-marks">
            {([{key:"starred",label:"Star",Icon:Star},{key:"important",label:"Important",Icon:Flag}] as const).map(({key,label,Icon})=>
              <Button type="button" key={key} className="icon-control" title={label} aria-label={label} aria-pressed={Boolean(row[key])}
                disabled={markPending[row.id+key]} onClick={()=>void markEmail(row,key)}><Icon size={16}/></Button>)}
          </div>}</div>
        </article>;
      })}
    </>}

    </section>
    {selected && <section className={expanded?"detail expanded-reader":"detail"} aria-label="Archive item">
      <div className="reader-toolbar">
        <h2>{selected.title||"(No subject)"}</h2>
        <Button type="button" className="icon-control expand-control" title={expanded?"Restore split view":"Expand reader"} aria-label={expanded?"Restore split view":"Expand reader"}
          onClick={()=>setExpanded(!expanded)}>{expanded?<Minimize2 size={18}/>:<Maximize2 size={18}/>}</Button>
        <Button type="button" className="icon-control" title="Close reader" aria-label="Close reader"
          onClick={()=>{setExpanded(false);setSelected(null);}}><X size={18}/></Button>
      </div>
      <div className="reader-content" aria-busy={messageLoading}>
      {assignable(selected) && <div className="reader-collections"><Button type="button" onClick={()=>openPicker(rows.find(row=>row.id===selected.id && row.kind===selected.kind)??selected)}><Tags size={16}/> Collections</Button></div>}
      {selected.drive_id && <FileLink id={selected.drive_id} name={selected.title}/>}
      {messageLoading ? [1,2,3].map(n=><Skeleton key={n} className="loading-row"/>) : selected.thread_id && messages.map(message=>{
        const shown=opened[message.id] ?? focusedMessage===message.id;
        const sender=message.participants.find(p=>p[0]==="from");
        return <article id={"message-"+message.id} key={message.id} className="message-card" data-active={focusedMessage===message.id}>
          <div className="message-header">
            <Person name={sender?.[1]||message.sender_name} address={sender?.[2]||message.sender}/>
            {!shown && <span className="message-preview">{emailPreview(message.body)}</span>}
            {(message.attachments.some(file=>file.drive_id || !file.inline || !file.mime_type.toLowerCase().startsWith("image/")) || message.drive_links.some(link=>link.drive_id)) &&
              <Paperclip size={15} aria-label="Has attachments"/>}
            <DateLabel value={message.received_at}/>
            <Button type="button" className="icon-control disclosure-control"
              aria-label={shown?"Collapse message":"Expand message"} aria-expanded={shown}
              aria-controls={"content-"+message.id} onClick={()=>setOpened({...opened,[message.id]:!shown})}><ChevronDown size={17}/></Button>
          </div>
          <div id={"content-"+message.id} className="message-content" hidden={!shown}>
            {shown && <>
              <div className="envelope">{message.participants.filter(p=>p[0]!=="from").map(([role,name,email],i)=><span key={i}>{role} <Person name={name} address={email}/></span>)}</div>
        <EmailBody text={message.body}/>
        {message.attachments.length>0 && <ul aria-label="Attachments">{message.attachments.map(file=>
          <li key={file.id}>{file.drive_id ?
            <FileLink id={file.drive_id} name={file.name}/> :
            <span>{file.name} (awaiting archive copy)</span>}</li>)}</ul>}
        {message.drive_links.length>0 && <ul aria-label="Drive links">{message.drive_links.map(link=>
          <li key={link.source_url}>{link.drive_id ?
            <FileLink id={link.drive_id} name="Archived Drive file"/> :
            <span>Drive link awaiting review: {link.source_url}</span>}</li>)}</ul>}
            </>}
          </div>
        </article>;
      })}
      </div>
    </section>}
    </div>
  </div></div>;
}
