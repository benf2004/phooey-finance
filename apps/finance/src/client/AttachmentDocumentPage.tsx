import { useEffect, useState } from "react";
import { api } from "./api";
import { attachmentPath } from "./AttachmentUpload";
import { AttachmentPreview } from "./TransactionAttachments";
import { ErrorNotice } from "./ui";
import type { Attachment } from "../shared/attachments";
import "./attachments.css";

// This is only an authenticated transaction view, not a share link. Resolve
// the selected file against its owning transaction's protected attachment
// list before fetching the PDF. The server's existing authorization stays
// the sole gate and no filename or file contents are placed in the URL.
export default function AttachmentDocumentPage({transactionId,attachmentId}:{
  transactionId:string;
  attachmentId:string;
}) {
  const [attachment,setAttachment]=useState<Attachment|null>(null);
  const [error,setError]=useState<string|null>(null);
  useEffect(()=>{
    const abort=new AbortController();
    void api<Attachment[]>(attachmentPath(transactionId),{signal:abort.signal}).then((items)=>{
      if(abort.signal.aborted)return;
      const selected=items.find(item=>item.id===attachmentId&&item.transaction_id===transactionId&&item.content_type==="application/pdf");
      if(!selected){setError("This PDF is not available in this transaction.");return;}
      setAttachment(selected);
    }).catch(()=>{
      if(!abort.signal.aborted)setError("This PDF is not available. Sign in or return to your transactions.");
    });
    return ()=>abort.abort();
  },[transactionId,attachmentId]);
  if(attachment)return <AttachmentPreview attachment={attachment} standalone onClose={()=>location.assign("/transactions")} />;
  return <main className="attachment-document-page">
    <header className="attachment-document-header"><h1>PDF preview</h1><a className="button secondary" href="/transactions">Transactions</a></header>
    {error?<ErrorNotice error={error}/>:<p role="status">Loading PDF preview…</p>}
  </main>;
}
