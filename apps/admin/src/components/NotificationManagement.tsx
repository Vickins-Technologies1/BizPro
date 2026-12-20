"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { hasPlatformAdminPermission, type PlatformAdminRole } from "@vbo/shared";

type Audience = { type: string; ids?: string[]; value?: string };
type Content = { title: string; body: string; category: string; routeName: string; routeParams: Record<string, unknown>; imageUrl: string; actionsEnabled: boolean; subject: string; emailBody: string; plainText: string; ctaUrl: string; ctaLabel: string };
type Campaign = { _id: string; name: string; content: Content; audience: Audience; channels: string[]; scheduledAt: string; status: string; createdAt: string };
type Count = { _id: { channel: string; status: string }; count: number };
type DeviceCount = { _id: string; count: number };
type Dashboard = { totalCampaigns: number; counts: Count[]; deviceCounts: DeviceCount[]; recent: Campaign[]; workers: Array<{ name: string; lastRunAt?: string; lastError?: string }>; errors: Array<{ _id: string | null; count: number }> };
type Page = { items: Campaign[]; total: number; limit: number; page: number };
type Detail = { campaign: Campaign; items: Array<{ userId: string; channel: string; status: string; errorCode?: string; attempts: number; attemptHistory?: Array<{ at: string; outcome: string; code?: string }> }>; total: number; counts: Count[]; deviceCounts: DeviceCount[]; deviceItems: Array<{ userId: string; deviceId: string; status: string; providerId?: string; errorCode?: string }> };
type Group = { _id: string; name: string };
const base = "/api-proxy/platform-admin/notification-campaigns";
const emptyContent: Content = { title: "", body: "", category: "general", routeName: "", routeParams: {}, imageUrl: "", actionsEnabled: true, subject: "", emailBody: "", plainText: "", ctaUrl: "", ctaLabel: "" };
const audienceTypes = [["all_users", "All users"], ["all_businesses", "All businesses"], ["owners", "Business owners"], ["employees", "Employees"], ["users", "Selected users"], ["businesses", "Selected businesses"], ["plan", "Subscription plan"], ["status", "Account status"], ["group", "Custom group"]];

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.message === "string" ? data.message : `Request failed (${response.status})`);
  return data as T;
}
const formatDate = (value: string) => value ? new Date(value).toLocaleString() : "—";
const errorText = (error: unknown) => error instanceof Error ? error.message : "Request failed";
const sum = (counts: Count[], channel?: string, statuses?: string[]) => counts.filter((row) => (!channel || row._id.channel === channel) && (!statuses || statuses.includes(row._id.status))).reduce((n, row) => n + row.count, 0);

export function NotificationManagement({ role }: { role: PlatformAdminRole }) {
  const canManage = hasPlatformAdminPermission(role, "platform_users:manage");
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [history, setHistory] = useState<Page | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailPage, setDetailPage] = useState(1);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [composing, setComposing] = useState(false);
  const [name, setName] = useState("");
  const [content, setContent] = useState<Content>({ ...emptyContent });
  const [params, setParams] = useState("{}");
  const [channels, setChannels] = useState<string[]>(["push"]);
  const [audience, setAudience] = useState<Audience>({ type: "all_users" });
  const [ids, setIds] = useState("");
  const [scheduled, setScheduled] = useState("");
  const [estimate, setEstimate] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [submissionKey, setSubmissionKey] = useState("");
  const [revision, setRevision] = useState(0);
  const [groupName, setGroupName] = useState("");
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    setError("");
    api<Dashboard>("/dashboard").then((data) => { if (active) setDashboard(data); }).catch((cause) => { if (active) setError(errorText(cause)); });
    if (canManage) {
      const query = new URLSearchParams({ page: String(page), limit: "20", search, status });
      api<Page>(`?${query}`).then((data) => { if (active) setHistory(data); }).catch((cause) => { if (active) setError(errorText(cause)); });
      api<Group[]>("/groups").then((data) => { if (active) setGroups(data); }).catch((cause) => { if (active) setError(errorText(cause)); });
    }
    return () => { active = false; };
  }, [page, search, status, revision, canManage]);

  function draftAudience(): Audience {
    return ["users", "businesses"].includes(audience.type) ? { type: audience.type, ids: [...new Set(ids.split(/[\s,]+/).filter(Boolean))] } : audience;
  }
  function openComposer(campaign?: Campaign) {
    setName(campaign ? `${campaign.name} (copy)` : "");
    setContent(campaign ? { ...emptyContent, ...campaign.content } : { ...emptyContent });
    setParams(JSON.stringify(campaign?.content.routeParams ?? {}, null, 2));
    setChannels(campaign?.channels ?? ["push"]); setAudience(campaign?.audience ?? { type: "all_users" });
    setIds(campaign?.audience.ids?.join(", ") ?? ""); setScheduled(""); setEstimate(null);
    setSubmissionKey(crypto.randomUUID()); setError(""); setComposing(true); setDetail(null);
  }
  async function action(path: string, message: string) {
    if (!window.confirm(message)) return;
    setError(""); setBusy(true);
    try { await api(path, {}); setNotice("Campaign updated."); setDetail(null); refresh(); }
    catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  async function showDetail(id: string, nextPage = 1) {
    setError("");
    try { const data = await api<Detail>(`/${id}?page=${nextPage}&limit=20`); setDetail(data); setDetailPage(nextPage); setComposing(false); }
    catch (cause) { setError(errorText(cause)); }
  }
  async function countRecipients() {
    setError(""); setBusy(true);
    try { const result = await api<{ count: number }>("/estimate", { audience: draftAudience() }); setEstimate(result.count); }
    catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setError("");
    if (estimate === null) { setError("Estimate recipients before submitting."); return; }
    if (!window.confirm(`Submit this campaign for approximately ${estimate} users?`)) return;
    setBusy(true);
    try {
      const routeParams = JSON.parse(params || "{}");
      await api("", { name, content: { ...content, routeParams }, channels, audience: draftAudience(), submissionKey, ...(scheduled ? { scheduledAt: new Date(scheduled).toISOString() } : {}) });
      setComposing(false); setNotice("Campaign scheduled for processing."); refresh();
    } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  async function createGroup() {
    setBusy(true); setError("");
    try { await api("/groups", { name: groupName, userIds: ids.split(/[\s,]+/).filter(Boolean) }); setGroupName(""); setNotice("Recipient group created."); refresh(); }
    catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  const update = (key: keyof Content, value: string) => setContent((current) => ({ ...current, [key]: value }));
  const field = (label: string, key: keyof Content, multiline = false) => <label>{label}{multiline ? <textarea value={String(content[key])} onChange={(e) => update(key, e.target.value)}/> : <input value={String(content[key])} onChange={(e) => update(key, e.target.value)}/>}</label>;
  const counts = dashboard?.counts ?? [];
  const rate = (channel: string) => { const total = sum(counts, channel); return total ? `${Math.round(sum(counts, channel, ["provider_confirmed", "provider_accepted", "provider_delivered"]) / total * 100)}%` : "—"; };
  return <>
    <div className="page-heading"><div><div className="eyebrow">DIRA OS · PLATFORM OPERATIONS</div><h1>Notifications</h1><p>Manage push and email campaigns and inspect provider outcomes.</p></div>{canManage && <button className="primary-button" onClick={() => openComposer()}>Compose campaign</button>}</div>
    {error && <div className="inline-alert danger" role="alert">{error}</div>}{notice && <div className="inline-alert" role="status">{notice}<button onClick={() => setNotice("")}>Dismiss</button></div>}
    {!dashboard ? <div className="skeleton-grid"><i/><i/><i/></div> : <div className="metric-grid">{[
      ["Campaigns", dashboard.totalCampaigns], ["Push recipients", sum(counts, "push")], ["Email recipients", sum(counts, "email")],
      ["Push provider confirmed", sum(counts, "push", ["provider_confirmed"])], ["Email provider accepted", sum(counts, "email", ["provider_accepted"])],
      ["Failed", sum(counts, undefined, ["failed"])], ["Pending", sum(counts, undefined, ["queued", "processing", "receipt_pending", "email_pending", "device_pending"])],
      ["Push confirmation rate", rate("push")], ["Email acceptance rate", rate("email")]
    ].map(([label, value]) => <div className="metric-card blue" key={String(label)}><span>{label}</span><strong>{value}</strong></div>)}</div>}
    <p className="muted-small">Provider confirmation does not establish delivery to a device or inbox. Unknown outcomes are excluded from success rates.</p>
    {dashboard && <section className="panel"><h2>Worker health</h2>
      {dashboard.workers.length ? dashboard.workers.map((worker) => <div className="distribution-row" key={worker.name}><span>{worker.name}</span><span>{worker.lastRunAt ? formatDate(worker.lastRunAt) : "No successful run recorded"}{worker.lastError ? ` · ${worker.lastError}` : ""}</span></div>) : <p>No worker heartbeat recorded yet.</p>}
      <h2>Push device deliveries</h2>{dashboard.deviceCounts.map((entry) => <div className="distribution-row" key={entry._id}><span>{entry._id}</span><span>{entry.count}</span></div>)}
      <h2>Delivery errors</h2>{dashboard.errors.length ? dashboard.errors.map((entry) => <div className="distribution-row" key={entry._id ?? "unknown"}><span>{entry._id ?? "Unknown"}</span><span>{entry.count}</span></div>) : <p>No failed or unknown deliveries recorded.</p>}
    </section>}
    {composing && <section className="panel notification-composer"><div className="panel-heading"><h2>Compose campaign</h2><button className="secondary-button" onClick={() => setComposing(false)}>Close</button></div>
      <form onSubmit={submit}><label>Campaign name<input required value={name} onChange={(e) => setName(e.target.value)}/></label>
        <div className="toolbar">{["push", "email"].map((channel) => <label key={channel}><input type="checkbox" checked={channels.includes(channel)} onChange={(e) => setChannels((current) => e.target.checked ? [...current, channel] : current.filter((item) => item !== channel))}/> {channel}</label>)}</div>
        {channels.includes("push") && <fieldset><legend>Push notification</legend>{field("Title", "title")}{field("Message", "body", true)}{field("Category", "category")}{field("Image URL", "imageUrl")}{field("Destination", "routeName")}<label><span><input type="checkbox" checked={content.actionsEnabled} onChange={(e) => setContent((current) => ({ ...current, actionsEnabled: e.target.checked }))}/> Include notification actions</span></label><label>Navigation parameters (JSON)<textarea value={params} onChange={(e) => setParams(e.target.value)}/></label><div className="notification-preview"><strong>{content.title || "Push title"}</strong><p>{content.body || "Message preview"}</p></div></fieldset>}
        {channels.includes("email") && <fieldset><legend>Email</legend>{field("Subject", "subject")}{field("Email content", "emailBody", true)}{field("Plain-text fallback", "plainText", true)}{field("CTA URL", "ctaUrl")}{field("CTA label", "ctaLabel")}<div className="notification-preview"><small>Dira OS</small><strong>{content.subject || "Email subject"}</strong><p>{content.emailBody || "Email preview"}</p></div></fieldset>}
        <fieldset><legend>Recipients and schedule</legend><label>Audience<select value={audience.type} onChange={(e) => { setAudience({ type: e.target.value }); setIds(""); setEstimate(null); }}>{audienceTypes.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          {["users", "businesses"].includes(audience.type) && <label>Database identifiers, separated by commas<textarea value={ids} onChange={(e) => { setIds(e.target.value); setEstimate(null); }}/></label>}
          {["plan", "status", "group"].includes(audience.type) && <label>{audience.type === "group" ? "Recipient group" : "Filter value"}{audience.type === "group" ? <select value={audience.value ?? ""} onChange={(e) => { setAudience({ ...audience, value: e.target.value }); setEstimate(null); }}><option value="">Select group</option>{groups.map((group) => <option key={group._id} value={group._id}>{group.name}</option>)}</select> : <input value={audience.value ?? ""} onChange={(e) => { setAudience({ ...audience, value: e.target.value }); setEstimate(null); }}/>}</label>}
          <label>Scheduled time (leave blank to send now)<input type="datetime-local" value={scheduled} onChange={(e) => setScheduled(e.target.value)}/></label>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void countRecipients()}>Estimate recipients</button><span>{estimate === null ? "" : `${estimate.toLocaleString()} users estimated`}</span>
        </fieldset><button className="primary-button" disabled={busy || !channels.length || estimate === null}>Submit campaign</button>
      </form></section>}
    {detail && <section className="panel"><div className="panel-heading"><h2>{detail.campaign.name}</h2><button className="secondary-button" onClick={() => setDetail(null)}>Close</button></div>
      <p>{detail.campaign.status} · {formatDate(detail.campaign.scheduledAt)}</p><div className="table-scroll"><table><thead><tr><th>User</th><th>Channel</th><th>Outcome</th><th>Attempts</th><th>Error</th></tr></thead><tbody>{detail.items.map((item, i) => <tr key={i}><td>{item.userId}</td><td>{item.channel}</td><td>{item.status}</td><td>{item.attempts}{item.attemptHistory?.map((attempt, index) => <small key={index} style={{ display: "block" }}>{formatDate(attempt.at)} · {attempt.outcome}{attempt.code ? ` · ${attempt.code}` : ""}</small>)}</td><td>{item.errorCode || "—"}</td></tr>)}</tbody></table></div>
      {detail.deviceCounts.length > 0 && <><h3>Device deliveries</h3><p>{detail.deviceCounts.map((row) => `${row._id}: ${row.count}`).join(" · ")}</p><div className="table-scroll"><table><thead><tr><th>User</th><th>Device</th><th>Outcome</th><th>Ticket</th><th>Error</th></tr></thead><tbody>{detail.deviceItems.map((row) => <tr key={`${row.userId}:${row.deviceId}`}><td>{row.userId}</td><td>{row.deviceId}</td><td>{row.status}</td><td>{row.providerId || "—"}</td><td>{row.errorCode || "—"}</td></tr>)}</tbody></table></div><small>Showing up to 100 device deliveries.</small></>}
      <div className="toolbar"><button disabled={detailPage <= 1} onClick={() => void showDetail(detail.campaign._id, detailPage - 1)}>Previous</button><span>Page {detailPage}</span><button disabled={detailPage * 20 >= detail.total} onClick={() => void showDetail(detail.campaign._id, detailPage + 1)}>Next</button></div></section>}
    {canManage && <><section className="panel"><div className="panel-heading"><h2>Campaign history</h2><button className="secondary-button" onClick={refresh}>Refresh</button></div>
      <div className="toolbar"><input placeholder="Search campaigns" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }}/><select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{["scheduled", "processing", "completed", "completed_with_errors", "failed", "cancelled"].map((value) => <option key={value}>{value}</option>)}</select></div>
      {!history ? <div className="skeleton-grid"><i/><i/><i/></div> : !history.items.length ? <p>No campaigns found.</p> : <div className="table-scroll"><table><thead><tr><th>Campaign</th><th>Status</th><th>Channels</th><th>Scheduled</th><th>Actions</th></tr></thead><tbody>{history.items.map((campaign) => <tr key={campaign._id}><td>{campaign.name}</td><td>{campaign.status}</td><td>{campaign.channels.join(", ")}</td><td>{formatDate(campaign.scheduledAt)}</td><td><div className="table-actions"><button onClick={() => void showDetail(campaign._id)}>Details</button><button onClick={() => openComposer(campaign)}>Duplicate</button>{campaign.status === "scheduled" && <button disabled={busy} onClick={() => void action(`/${campaign._id}/cancel`, "Cancel this scheduled campaign?")}>Cancel</button>}{["completed", "completed_with_errors", "failed"].includes(campaign.status) && <button disabled={busy} onClick={() => void action(`/${campaign._id}/retry`, "Retry failed deliveries?")}>Retry failed</button>}</div></td></tr>)}</tbody></table></div>}
      <div className="toolbar"><button disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page}</span><button disabled={!history || page * history.limit >= history.total} onClick={() => setPage(page + 1)}>Next</button></div>
    </section><section className="panel"><h2>Create recipient group</h2><div className="toolbar"><input placeholder="Group name" value={groupName} onChange={(e) => setGroupName(e.target.value)}/><input placeholder="User identifiers, comma separated" value={ids} onChange={(e) => setIds(e.target.value)}/><button disabled={busy || !groupName || !ids} onClick={() => void createGroup()}>Create group</button></div></section></>}
  </>;
}
