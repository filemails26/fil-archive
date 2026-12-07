import {db} from "../../../lib/db";
import {parse} from "../../../lib/query";
import {session} from "../../../lib/session";
import {driveMatches} from "../../../lib/drive";

const headers = {"Cache-Control":"private, no-store"};
const reply = (data:unknown,status=200) => Response.json(data,{status,headers});

export async function GET(request:Request) {
  if (!await session(request)) return reply({error:"Sign in with an approved account to view the archive."},401);
  const params = new URL(request.url).searchParams;
  const sql = db();
  if (params.get("collections")==="1") {
    return reply({collections:await sql`
      select names.name, coalesce(c.color,'teal') as color
      from (select name from archive.collections union select name from archive.tags) names
      left join archive.collections c on c.name=names.name order by lower(names.name),names.name`
    });
  }
  const contactTerm = params.get("contacts");
  if(contactTerm!==null) {
    const pattern="%"+contactTerm.trim().slice(0,100).replace(/[\\%_]/g,"\\$&")+"%";
    return reply({contacts:await sql`select name,email from archive.contacts
      where name ilike ${pattern} or email ilike ${pattern}
      order by lower(coalesce(nullif(name,''),email)),email limit 8`});
  }
  const thread = params.get("thread");
  if (thread) {
    const messages = await sql`select m.id,subject,sender,received_at,body,participants,
      (select nullif(name,'') from archive.contacts where email=m.sender) as sender_name,
      coalesce((select jsonb_agg(jsonb_build_object('id',a.part_id,'name',a.filename,
        'drive_id',a.drive_id,'drive_account',a.drive_account,'inline',a.inline,'mime_type',a.mime_type) order by a.part_id)
        from archive.attachment_occurrences a where a.message_id=m.id),'[]'::jsonb) as attachments,
      coalesce((select jsonb_agg(jsonb_build_object('source_url',l.source_url,'drive_id',l.archive_drive_id)
        order by l.source_url) from archive.message_drive_links l where l.message_id=m.id),'[]'::jsonb) as drive_links
      from archive.messages m where thread_id=${thread} order by received_at,m.id`;
    return messages.length ? reply({messages}) : reply({error:"Conversation not found."},404);
  }
  const query = params.get("q") ?? "";
  if (query.length > 1000) return reply({error:"Search is too long."},400);
  let parsed;
  try { parsed = parse(query); } catch (error) { return reply({error:(error as Error).message},400); }
  const {filters:f,words} = parsed;
  const scope = f.in ?? "emails";
  const view = params.get("view") ?? "all";
  const grouped = view==="all" && scope==="emails" && !words && Object.keys(f).every(k=>k==="in");
  const own = (process.env.ARCHIVE_MAILBOX_ADDRESSES ?? "").toLowerCase().split(",").map(s=>s.trim()).filter(Boolean);
  if ((view==="sent" || view==="received") && !own.length) return reply({error:"Configure ARCHIVE_MAILBOX_ADDRESSES to use this view."},400);
  const sort = params.get("sort") ?? (scope === "contacts" ? "az" : "recent");
  const sorting = {
    recent:sql`date desc nulls last`, oldest:sql`date asc nulls last`,
    az:sql`lower(title) asc nulls last`, za:sql`lower(title) desc nulls last`,
  };
  if (!Object.hasOwn(sorting,sort)) return reply({error:"Invalid sort order."},400);
  const page = Number(params.get("page") ?? "1");
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return reply({error:"Invalid page."},400);
  const contains = (value:string) => "%" + value.replace(/[\\%_]/g,"\\$&") + "%";
  const type = f.type?.toLowerCase() ?? "";
  let documentIds:string[] = [];
  let notice = "";
  const includesDocuments = ["documents","everything"].includes(scope) &&
    !f.from && !f.to && !f.with && !f.subject && !f.has && !f.filename;
  if (words && includesDocuments) {
    try { documentIds = await driveMatches(words); }
    catch (error) { notice = error instanceof Error ? error.message : "Drive A search is unavailable."; }
  }
  const matchName = (fragment:string) => contains(fragment);
  const rows = await sql`
    with mail_with_files as (
      select m.*, (m.has_attachment or exists(
        select 1 from archive.attachment_occurrences a where a.message_id=m.id
          and (a.drive_id is not null or not a.inline or lower(a.mime_type) not like 'image/%')
      ) or exists(
        select 1 from archive.message_drive_links l where l.message_id=m.id and l.archive_drive_id is not null
      )) as has_files
      from archive.messages m
    ), matching_mail as (
      select m.* from mail_with_files m where true
      ${view==="starred" ? sql`and m.starred` : sql``}
      ${view==="important" ? sql`and m.important` : sql``}
      ${view==="sent" ? sql`and lower(m.sender) in ${sql(own)}` : sql``}
      ${view==="received" ? sql`and lower(m.sender) not in ${sql(own)}` : sql``}
      ${f.subject ? sql`and m.subject ilike ${contains(f.subject)}` : sql``}
      ${f.from ? sql`and m.sender = lower(${f.from})` : sql``}
      ${f.to ? sql`and lower(${f.to}) = any(m.recipients)` : sql``}
      ${f.with ? sql`and (lower(${f.with}) = any(m.recipients) or lower(${f.with}) = m.sender)` : sql``}
      ${f.after ? sql`and m.received_at >= (${f.after}::date::timestamp at time zone 'Asia/Kolkata')` : sql``}
      ${f.before ? sql`and m.received_at < (${f.before}::date::timestamp at time zone 'Asia/Kolkata')` : sql``}
      ${f.has ? sql`and m.has_files = ${f.has === "attachment"}` : sql``}
      ${f.tag ? sql`and exists(select 1 from archive.tags t where t.kind='thread' and t.entity_id=m.thread_id and lower(t.name)=lower(${f.tag}))` : sql``}
    ), results as (
      select 'email' as kind, m.id, m.thread_id, m.subject as title,m.sender,
        m.received_at as date,left(m.body,200) as preview,m.has_files as has_attachment,null::text as drive_id
      from matching_mail m where ${["emails","everything"].includes(scope)}
      ${f.intitle ? sql`and m.subject ilike ${contains(f.intitle)}` : sql``}
      ${words ? sql`and (m.search_vector @@ websearch_to_tsquery('simple',${words})
        or m.subject operator(extensions.%) ${words})` : sql``}
      ${f.filename || type ? sql`and exists(select 1 from archive.attachment_occurrences a where a.message_id=m.id
        ${f.filename ? sql`and a.filename ilike ${contains(f.filename)}` : sql``}
        ${type ? sql`and (lower(a.mime_type)=${type} or lower(a.filename) like ${"%."+type})` : sql``})` : sql``}
      union all
      select 'attachment',m.id||':'||a.part_id,m.thread_id,a.filename,m.sender,m.received_at,a.mime_type,true,a.drive_id
      from matching_mail m join archive.attachment_occurrences a on a.message_id=m.id
      where ${["attachments","everything"].includes(scope)}
      ${f.intitle ? sql`and a.filename ilike ${contains(f.intitle)}` : sql``}
      ${f.filename ? sql`and a.filename ilike ${contains(f.filename)}` : sql``}
      ${type ? sql`and (lower(a.mime_type)=${type} or lower(a.filename) like ${"%."+type})` : sql``}
      ${words ? sql`and (a.filename ilike ${matchName(words.replaceAll('"',""))} or a.filename operator(extensions.%) ${words})` : sql``}
      union all
      select 'document', d.id,null,d.title,null,d.modified_at,array_to_string(d.path,' / '),false,d.drive_id
      from archive.documents d where ${includesDocuments}
      ${f.intitle ? sql`and d.title ilike ${contains(f.intitle)}` : sql``}
      ${f.after ? sql`and d.modified_at >= (${f.after}::date::timestamp at time zone 'Asia/Kolkata')` : sql``}
      ${f.before ? sql`and d.modified_at < (${f.before}::date::timestamp at time zone 'Asia/Kolkata')` : sql``}
      ${f.tag ? sql`and exists(select 1 from archive.tags t where t.kind='document' and t.entity_id=d.id and lower(t.name)=lower(${f.tag}))` : sql``}
      ${type ? sql`and (lower(d.mime_type)=${type} or lower(d.title) like ${"%."+type})` : sql``}
      ${words ? sql`and (d.title ilike ${contains(words.replaceAll('"',""))} or d.title operator(extensions.%) ${words}
        or d.drive_id in (select jsonb_array_elements_text(${JSON.stringify(documentIds)}::jsonb)))` : sql``}
      union all
      select 'contact',email,null,coalesce(nullif(name,''),email),email,null,email,false,null
      from archive.contacts where ${["contacts","everything"].includes(scope) && !Object.keys(f).some(k=>k!=="in")}
      ${words ? sql`and (email ilike ${contains(words)} or name ilike ${contains(words)} or name operator(extensions.%) ${words})` : sql``}
    ), ranked as (
      select results.*, row_number() over w as position, count(*) over(partition by thread_id) as thread_count,
        bool_or(has_attachment) over(partition by thread_id) as thread_files
      from results window w as (partition by thread_id order by date desc,id desc)
    ) select results.*,count(*) over()::int as total, case when kind in ('email','attachment') then
      (select nullif(person->>1,'') from archive.messages source,
       lateral jsonb_array_elements(source.participants) person
       where source.id=split_part(results.id,':',1) and person->>0='from' limit 1)
      end as sender_name,
      (select nullif(name,'') from archive.contacts where email=results.sender) as contact_name
       ,array(select t.name from archive.tags t where
        (t.kind='thread' and t.entity_id=results.thread_id) or
        (t.kind='document' and results.kind='document' and t.entity_id=results.id)) as collection_names
       ,case when results.kind='email' then (select starred from archive.messages where id=results.id) end as starred
      ,case when results.kind='email' then (select important from archive.messages where id=results.id) end as important
      from ranked results where ${!grouped} or position=1 order by ${sorting[sort as keyof typeof sorting]},kind,id desc
      limit 51 offset ${(page-1)*50}`;
  return reply({rows:rows.slice(0,50),next:rows.length>50,total:rows[0]?.total??0,grouped,notice});
}

export async function POST(request:Request) {
  if (!await session(request)) return reply({error:"Sign in with an approved account to edit tags."},401);
  const data = await request.json().catch(()=>null);
  if (data?.action === "mark") {
    if (typeof data.id !== "string" || typeof data.value !== "boolean" ||
        !["starred","important"].includes(data.mark)) return reply({error:"Invalid message mark."},400);
    const sql = db();
    const rows = data.mark === "starred"
      ? await sql`update archive.messages set starred=${data.value} where id=${data.id} returning id`
      : await sql`update archive.messages set important=${data.value} where id=${data.id} returning id`;
    return rows.length ? reply({ok:true}) : reply({error:"Message not found."},404);
  }
  if (typeof data?.name !== "string" || !data.name.trim() || data.name.length > 100)
    return reply({error:"Invalid collection name."},400);
  const sql = db();
  const name = data.name.trim();
  if (data.action === "delete") {
    await sql.begin(async tx=>{
      await tx`delete from archive.tags where name=${name}`;
      await tx`delete from archive.collections where name=${name}`;
    });
    return reply({ok:true});
  }
  if (data.action === "create" || data.action === "color") {
    const color = data.color ?? "teal";
    if (!["teal","amber","violet","rose","blue"].includes(color))
      return reply({error:"Invalid collection color."},400);
    if (data.action === "create") {
      const rows = await sql`insert into archive.collections(name,color) values (${name},${color})
        on conflict do nothing returning name`;
      if (!rows.length) return reply({error:"That collection already exists."},409);
    } else {
      await sql`insert into archive.collections(name,color) select ${name},${color}
        where exists(select 1 from archive.collections where name=${name} union select 1 from archive.tags where name=${name})
        on conflict(name) do update set color=excluded.color`;
    }
    return reply({ok:true});
  }
  const targets = data.targets;
  if (!Array.isArray(targets) || !targets.length || targets.length > 100000 ||
      targets.some(t=> !t || !["thread","document"].includes(t.kind) || typeof t.id !== "string"))
    return reply({error:"Select conversations or documents to organize."},400);
  const [collection] = await sql`select name from archive.collections where name=${name}
    union select name from archive.tags where name=${name} limit 1`;
  if (!collection) return reply({error:"Create the collection in the sidebar first."},404);
  const input = sql.json(targets);
  if (data.remove === true) {
    await sql`delete from archive.tags t using jsonb_to_recordset(${input}::jsonb) as selected(kind text,id text)
      where t.kind=selected.kind and t.entity_id=selected.id and t.name=${name}`;
  } else {
    await sql`insert into archive.tags(kind,entity_id,name)
      select distinct selected.kind,selected.id,${name}
      from jsonb_to_recordset(${input}::jsonb) as selected(kind text,id text)
      where (selected.kind='thread' and exists(select 1 from archive.threads where id=selected.id))
         or (selected.kind='document' and exists(select 1 from archive.documents where id=selected.id))
      on conflict do nothing`;
  }
  return reply({ok:true});
}
