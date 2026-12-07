/** Match indexed Drive content using the separate account A read grant. */
export async function driveMatches(words:string) {
  const {DRIVE_CLIENT_ID,DRIVE_CLIENT_SECRET,DRIVE_REFRESH_TOKEN} = process.env;
  if (!DRIVE_CLIENT_ID || !DRIVE_CLIENT_SECRET || !DRIVE_REFRESH_TOKEN)
    throw new Error("Document body search is awaiting a Drive A read grant.");
  const token = await fetch("https://oauth2.googleapis.com/token",{
    method:"POST", cache:"no-store",signal:AbortSignal.timeout(10000),
    body:new URLSearchParams({client_id:DRIVE_CLIENT_ID,client_secret:DRIVE_CLIENT_SECRET,
      refresh_token:DRIVE_REFRESH_TOKEN,grant_type:"refresh_token"})
  });
  if (!token.ok) throw new Error("Drive A search is unavailable.");
  const {access_token} = await token.json();
  const terms = [...words.matchAll(/"([^"]+)"|[^\s"]+/g)].map(match=>match[1] ?? match[0]);
  if (!terms.length) return [];
  const escape = (term:string)=>term.replaceAll("\\","\\\\").replaceAll("'","\\'");
  const q = ["trashed=false",...terms.map(term=>"fullText contains '"+escape(term)+"'")].join(" and ");
  const ids:string[] = [];
  let pageToken:string|undefined;
  do {
    const params = new URLSearchParams({q,fields:"nextPageToken,incompleteSearch,files(id)",pageSize:"1000"});
    if (pageToken) params.set("pageToken",pageToken);
    const result = await fetch("https://www.googleapis.com/drive/v3/files?"+params,{
      headers:{Authorization:"Bearer "+access_token},cache:"no-store",signal:AbortSignal.timeout(10000)
    });
    if (!result.ok) throw new Error("Drive A search is unavailable.");
    const page = await result.json();
    if (page.incompleteSearch) throw new Error("Drive A returned incomplete results.");
    ids.push(...page.files.map((file:{id:string})=>file.id));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return ids;
}
