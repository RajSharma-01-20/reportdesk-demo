import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock3,
  Download,
  FileText,
  Inbox,
  Info,
  Link2,
  LoaderCircle,
  LogOut,
  Mail,
  MessageSquareText,
  Paperclip,
  Plus,
  Send,
  Search,
  ShieldAlert,
  ShieldCheck,
  UploadCloud,
  UserRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { addEmployeeMessage, addNote, downloadOriginal, getMyReport, getMyReports, getReport, getReports, getReportStatus, requestContext, submitReport, updateReport } from "./api";
import { initializeAuth, onUnauthorized, signIn, signOut, useLocalRole, type AuthState } from "./auth";
import { REPORTER_ACTIONS, REPORTER_CONCERNS, type Disposition, type EmployeeReport, type ReportDetail, type ReportStatus, type ReportStatusReceipt, type ReportSummary, type ReporterAction, type ReporterConcern } from "./types";

type View = "analyst" | "my_reports" | "submit" | "receipt";
type QueueTab = "needs_review" | "in_progress" | "resolved";

const MAX_FILE_BYTES = 5 * 1024 * 1024;

function statusLabel(status: ReportStatus): string {
  return {
    new: "Needs review",
    in_review: "In progress",
    waiting: "Waiting for context",
    resolved: "Resolved",
  }[status];
}

function dispositionLabel(disposition: Disposition | null): string {
  if (!disposition) return "No assessment recorded";
  return {
    suspicious: "Suspicious",
    benign: "Benign",
    needs_context: "Needs more context",
  }[disposition];
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatAge(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "time unavailable";
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + "m ago";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h ago";
  return Math.floor(hours / 24) + "d ago";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(2) + " MB";
}

function StatusBadge({ status }: { status: ReportStatus }) {
  return <span className={"status-badge status-" + status}><span className="status-dot" />{statusLabel(status)}</span>;
}

function App() {
  const [view, setView] = useState<View>("analyst");
  const [auth, setAuth] = useState<AuthState & { loading: boolean }>({ config: null, user: null, error: "", loading: true });
  const [showSignInPreview, setShowSignInPreview] = useState(() => new URLSearchParams(window.location.search).get("preview") === "signin");
  const [signInPreviewMessage, setSignInPreviewMessage] = useState("");
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [myReports, setMyReports] = useState<EmployeeReport[]>([]);
  const [selectedMyCase, setSelectedMyCase] = useState("");
  const [myDetail, setMyDetail] = useState<EmployeeReport | null>(null);
  const [replyText, setReplyText] = useState("");
  const [contextText, setContextText] = useState("");
  const [selectedCase, setSelectedCase] = useState("");
  const [detail, setDetail] = useState<ReportDetail | null>(null);
  const [activeTab, setActiveTab] = useState<QueueTab>("needs_review");
  const [query, setQuery] = useState("");
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [disposition, setDisposition] = useState<Disposition>("needs_context");
  const [noteText, setNoteText] = useState("");
  const [receipt, setReceipt] = useState<ReportSummary | null>(null);
  const [trackingInput, setTrackingInput] = useState("");
  const [trackedStatus, setTrackedStatus] = useState<ReportStatusReceipt | null>(null);
  const [trackingBusy, setTrackingBusy] = useState(false);

  useEffect(() => {
    let active = true;
    onUnauthorized(() => {
      if (active) setAuth((current) => ({ ...current, user: null, error: "Your session expired. Sign in again to continue." }));
    });
    void initializeAuth().then((state) => {
      if (!active) return;
      setAuth({ ...state, loading: false });
      if (state.user) setView(state.user.role === "analyst" ? "analyst" : "my_reports");
    });
    return () => {
      active = false;
      onUnauthorized(null);
    };
  }, []);

  const refreshReports = useCallback(async () => {
    setLoadingList(true);
    try {
      const items = await getReports();
      setReports(items);
      setError("");
      const nextSelected = items[0]?.case_id || "";
      setSelectedCase(nextSelected);
      if (nextSelected) {
        setLoadingDetail(true);
        const nextDetail = await getReport(nextSelected);
        setDetail(nextDetail);
      } else {
        setDetail(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load reports.");
      setDetail(null);
    } finally {
      setLoadingDetail(false);
      setLoadingList(false);
    }
  }, []);

  const refreshMyReports = useCallback(async () => {
    setLoadingList(true);
    try {
      const items = await getMyReports();
      setMyReports(items);
      const next = items.find((item) => item.case_id === selectedMyCase) || items[0];
      setSelectedMyCase(next?.case_id || "");
      setMyDetail(next ? await getMyReport(next.case_id) : null);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load your reports.");
      setMyDetail(null);
    } finally {
      setLoadingList(false);
    }
  }, [selectedMyCase]);

  useEffect(() => {
    if (!auth.user) return;
    if (auth.user.role === "analyst") {
      void refreshReports();
      setMyReports([]);
      setMyDetail(null);
      return;
    }
    void refreshMyReports();
  }, [auth.user?.sub, auth.user?.role, refreshReports, refreshMyReports]);

  useEffect(() => {
    if (detail) setDisposition(detail.disposition || "needs_context");
  }, [detail?.id, detail?.disposition]);

  const filteredReports = useMemo(() => {
    const statusFiltered = reports.filter((report) => {
      if (activeTab === "needs_review") return report.status === "new";
      if (activeTab === "in_progress") return report.status === "in_review" || report.status === "waiting";
      return report.status === "resolved";
    });
    const needle = query.trim().toLowerCase();
    if (!needle) return statusFiltered;
    return statusFiltered.filter((report) =>
      [report.case_id, report.subject, report.from_address, report.reporter_name]
        .some((value) => value.toLowerCase().includes(needle)),
    );
  }, [activeTab, query, reports]);

  const tabCounts = useMemo(() => ({
    needs_review: reports.filter((item) => item.status === "new").length,
    in_progress: reports.filter((item) => item.status === "in_review" || item.status === "waiting").length,
    resolved: reports.filter((item) => item.status === "resolved").length,
  }), [reports]);

  async function openReport(caseId: string) {
    setSelectedCase(caseId);
    setLoadingDetail(true);
    setError("");
    setNotice("");
    try {
      setDetail(await getReport(caseId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the report.");
    } finally {
      setLoadingDetail(false);
    }
  }

  async function openMyReport(caseId: string) {
    setSelectedMyCase(caseId);
    setLoadingDetail(true);
    setError("");
    setNotice("");
    try {
      setMyDetail(await getMyReport(caseId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open your report.");
    } finally {
      setLoadingDetail(false);
    }
  }

  function selectQueueTab(tab: QueueTab) {
    setActiveTab(tab);
    setNotice("");
    const next = reports.find((report) => {
      if (tab === "needs_review") return report.status === "new";
      if (tab === "in_progress") return report.status === "in_review" || report.status === "waiting";
      return report.status === "resolved";
    });
    if (next) {
      void openReport(next.case_id);
    } else {
      setSelectedCase("");
      setDetail(null);
    }
  }

  async function saveReview() {
    if (!detail) return;
    setBusy(true);
    setError("");
    setNotice("");
    const status: ReportStatus = disposition === "needs_context" ? "in_review" : "resolved";
    try {
      const updated = await updateReport(detail.case_id, {
        disposition,
        status,
        assignee: detail.assignee || auth.user?.username || "Analyst",
      });
      setDetail(updated);
      const items = await getReports();
      setReports(items);
      setActiveTab(status === "resolved" ? "resolved" : "in_progress");
      setNotice("Review saved. The report status is now " + statusLabel(status).toLowerCase() + ".");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the review.");
    } finally {
      setBusy(false);
    }
  }

  async function claimReport() {
    if (!detail) return;
    setBusy(true);
    setError("");
    try {
      const updated = await updateReport(detail.case_id, { assignee: auth.user?.username || "Analyst", status: "in_review", disposition: null });
      setDetail(updated);
      setReports(await getReports());
      setActiveTab("in_progress");
      setNotice("Report assigned to you and moved to in progress.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the assignment.");
    } finally {
      setBusy(false);
    }
  }

  async function assignReport(assignee: string) {
    if (!detail) return;
    setBusy(true);
    setError("");
    try {
      const updated = await updateReport(detail.case_id, { assignee });
      setDetail(updated);
      setReports(await getReports());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the assignment.");
    } finally {
      setBusy(false);
    }
  }

  async function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !noteText.trim()) return;
    setBusy(true);
    setError("");
    try {
      const updated = await addNote(detail.case_id, noteText.trim());
      setDetail(updated);
      setNoteText("");
      setNotice("Internal note added.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add the note.");
    } finally {
      setBusy(false);
    }
  }

  async function sendContextRequest() {
    if (!detail || !contextText.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await requestContext(detail.case_id, contextText.trim());
      setDetail(updated);
      setReports(await getReports());
      setContextText("");
      setActiveTab("in_progress");
      setNotice("Context request sent. The report is now waiting for the employee.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not request more context.");
    } finally {
      setBusy(false);
    }
  }

  async function sendEmployeeReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!myDetail || !replyText.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await addEmployeeMessage(myDetail.case_id, replyText.trim());
      setMyDetail(updated);
      setMyReports((current) => current.map((item) => item.case_id === updated.case_id ? updated : item));
      setReplyText("");
      setNotice("Your reply was sent to the security team.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send your reply.");
    } finally {
      setBusy(false);
    }
  }

  function handleSubmitted(report: ReportSummary) {
    setReceipt(report);
    setTrackingInput(report.case_id);
    setTrackedStatus(null);
    setView("receipt");
    if (auth.user?.role === "employee") void refreshMyReports();
  }

  async function checkStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const caseId = trackingInput.trim().toUpperCase();
    if (!caseId) return;
    setTrackingBusy(true);
    setError("");
    setTrackedStatus(null);
    try {
      setTrackedStatus(await getReportStatus(caseId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not find that report.");
    } finally {
      setTrackingBusy(false);
    }
  }

  async function changeLocalRole(role: "employee" | "analyst") {
    try {
      const user = await useLocalRole(role);
      setAuth((current) => ({ ...current, user, error: "" }));
      setView(role === "analyst" ? "analyst" : "my_reports");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not switch the local demo user.");
    }
  }

  async function downloadCaseEmail() {
    if (!detail) return;
    try {
      await downloadOriginal(detail.case_id, detail.filename);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The original email could not be downloaded.");
    }
  }

  async function handleSignIn(email = "", password = "") {
    await signIn(email, password);
    if (auth.config?.mode === "supabase") {
      const state = await initializeAuth();
      setAuth({ ...state, loading: false });
      if (state.user) setView(state.user.role === "analyst" ? "analyst" : "my_reports");
    }
  }

  if (auth.loading) return <div className="auth-loading" role="status"><LoaderCircle className="spin" size={19} />Opening your secure workspace…</div>;
  if (showSignInPreview && auth.config?.mode === "local") return <SignInView
    error=""
    authMode="local"
    localPreview
    previewMessage={signInPreviewMessage}
    onSignIn={() => setSignInPreviewMessage("Hosted sign-in is not connected in this local preview. Configure an identity provider when deploying.")}
    onBack={() => {
      setShowSignInPreview(false);
      setSignInPreviewMessage("");
      window.history.replaceState({}, document.title, window.location.pathname);
    }}
  />;
  if (!auth.user) return <SignInView error={auth.error} authMode={auth.config?.mode} onSignIn={handleSignIn} />;

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" type="button" onClick={() => setView(auth.user?.role === "analyst" ? "analyst" : "my_reports")} aria-label="ReportDesk home">
          <span className="brand-mark"><Mail size={17} strokeWidth={1.8} /><span /></span>
          <span className="brand-word">ReportDesk</span>
        </button>
        <nav className="top-nav" aria-label="Workspace">
          {auth.user.role === "analyst" ? <button className={view === "analyst" ? "top-nav-link active" : "top-nav-link"} type="button" onClick={() => setView("analyst")}>
            <Inbox size={15} aria-hidden="true" />Analyst desk
          </button> : <button className={view === "my_reports" ? "top-nav-link active" : "top-nav-link"} type="button" onClick={() => setView("my_reports")}>
            <Inbox size={15} aria-hidden="true" />My reports
          </button>}
          <button className={view === "submit" || view === "receipt" ? "top-nav-link active" : "top-nav-link"} type="button" onClick={() => { setError(""); setView("submit"); }}>
            <Plus size={15} aria-hidden="true" />Report an email
          </button>
        </nav>
        <div className="demo-user">
          {auth.config?.mode === "local" ? <><span className="demo-pill">Local demo</span><label className="sr-only" htmlFor="demo-role">Demo role</label><select id="demo-role" className="role-switch" value={auth.user.role} onChange={(event) => void changeLocalRole(event.target.value as "employee" | "analyst")}><option value="analyst">Demo analyst</option><option value="employee">Demo employee</option></select></> : <><span className="demo-pill">{auth.user.username}</span><button type="button" className="signout-button" onClick={signOut} aria-label="Sign out"><LogOut size={15} />Sign out</button></>}
          <span className="user-avatar">{auth.user.role === "analyst" ? "AN" : "EM"}</span>
        </div>
      </header>

      {error && view !== "analyst" && view !== "receipt" && <div className="global-alert alert alert-error" role="alert"><AlertCircle size={16} />{error}<button type="button" aria-label="Dismiss error" onClick={() => setError("")}><X size={14} /></button></div>}
      {notice && view !== "analyst" && <div className="global-alert alert alert-success" role="status"><CheckCircle2 size={16} />{notice}<button type="button" aria-label="Dismiss message" onClick={() => setNotice("")}><X size={14} /></button></div>}

      {view === "analyst" && (
        <main className="page-wrap">
          <div className="page-heading">
            <div>
              <div className="eyebrow"><ShieldCheck size={14} /> HUMAN REVIEW WORKSPACE</div>
              <h1>Reported emails</h1>
              <p>Review what employees reported and record a human decision.</p>
            </div>
            <button className="button button-primary" type="button" onClick={() => { setError(""); setView("submit"); }}>
              <Plus size={16} />New report
            </button>
          </div>

          {error && <div className="alert alert-error" role="alert"><AlertCircle size={16} />{error}<button type="button" aria-label="Dismiss error" onClick={() => setError("")}><X size={14} /></button></div>}
          {notice && <div className="alert alert-success" role="status"><CheckCircle2 size={16} />{notice}<button type="button" aria-label="Dismiss message" onClick={() => setNotice("")}><X size={14} /></button></div>}

          <div className="queue-tabs" role="tablist" aria-label="Filter reports by status">
            <button className={activeTab === "needs_review" ? "queue-tab active" : "queue-tab"} type="button" role="tab" aria-selected={activeTab === "needs_review"} onClick={() => selectQueueTab("needs_review")}>Needs review <span>{tabCounts.needs_review}</span></button>
            <button className={activeTab === "in_progress" ? "queue-tab active" : "queue-tab"} type="button" role="tab" aria-selected={activeTab === "in_progress"} onClick={() => selectQueueTab("in_progress")}>In progress <span>{tabCounts.in_progress}</span></button>
            <button className={activeTab === "resolved" ? "queue-tab active" : "queue-tab"} type="button" role="tab" aria-selected={activeTab === "resolved"} onClick={() => selectQueueTab("resolved")}>Resolved <span>{tabCounts.resolved}</span></button>
            <span className="queue-total">{reports.length} total reports</span>
          </div>

          <section className="workbench" aria-label="Report queue and case details">
            <aside className="queue-panel">
              <div className="queue-toolbar">
                <span className="queue-title">Queue</span>
                <label className="search-field">
                  <Search size={15} aria-hidden="true" />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search reports" aria-label="Search reports" />
                </label>
              </div>
              <div className="report-list" aria-live="polite">
                {loadingList ? (
                  <div className="list-empty"><LoaderCircle className="spin" size={18} />Loading reports…</div>
                ) : filteredReports.length === 0 ? (
                  <div className="list-empty"><Inbox size={19} /><span>{reports.length === 0 ? "No reports yet" : "No reports match this view."}</span></div>
                ) : filteredReports.map((report) => (
                  <button
                    key={report.id}
                    type="button"
                    className={report.case_id === selectedCase ? "report-row selected" : "report-row"}
                    onClick={() => void openReport(report.case_id)}
                    aria-current={report.case_id === selectedCase ? "true" : undefined}
                  >
                    <span className="report-row-head"><span className="report-sender">{report.from_name || report.from_address || "Unknown sender"}</span><span className="report-age">{formatAge(report.created_at)}</span></span>
                    <span className="report-subject">{report.subject}</span>
                    <span className="report-row-foot"><span>{report.case_id} · {report.reporter_name}</span><StatusBadge status={report.status} /></span>
                  </button>
                ))}
              </div>
              <div className="queue-foot"><span className="queue-foot-dot" />Evidence is reviewed by a person</div>
            </aside>

            <section className="case-panel" aria-label="Selected report details">
              {loadingDetail ? (
                <div className="case-loading"><LoaderCircle className="spin" size={20} /><span>Opening case…</span></div>
              ) : detail ? (
                <CaseView
                  detail={detail}
                  disposition={disposition}
                  setDisposition={setDisposition}
                  onAssign={(assignee) => void assignReport(assignee)}
                  noteText={noteText}
                  setNoteText={setNoteText}
                  onSaveReview={() => void saveReview()}
                  onClaim={() => void claimReport()}
                  onSaveNote={(event) => void saveNote(event)}
                  onRequestContext={() => void sendContextRequest()}
                  onDownload={() => void downloadCaseEmail()}
                  contextText={contextText}
                  setContextText={setContextText}
                  busy={busy}
                />
              ) : (
                <div className="case-empty"><FileText size={28} /><h2>Select a report</h2><p>Choose an email report from the queue to review its details.</p></div>
              )}
            </section>
          </section>
        </main>
      )}

      {view === "my_reports" && <MyReportsView
        reports={myReports}
        selectedCase={selectedMyCase}
        detail={myDetail}
        loadingList={loadingList}
        loadingDetail={loadingDetail}
        replyText={replyText}
        setReplyText={setReplyText}
        onOpen={(caseId) => void openMyReport(caseId)}
        onRefresh={() => void refreshMyReports()}
        onReply={(event) => void sendEmployeeReply(event)}
        busy={busy}
      />}
      {view === "submit" && <SubmitView onBack={() => setView(auth.user?.role === "analyst" ? "analyst" : "my_reports")} onSubmitted={handleSubmitted} />}
      {view === "receipt" && <ReceiptView
        report={receipt}
        trackingInput={trackingInput}
        setTrackingInput={setTrackingInput}
        trackedStatus={trackedStatus}
        onCheckStatus={(event) => void checkStatus(event)}
        busy={trackingBusy}
        error={error}
        onDismissError={() => setError("")}
        onNewReport={() => { setReceipt(null); setError(""); setView("submit"); }}
        onHome={() => {
          setError("");
          if (auth.user?.role === "analyst") { setView("analyst"); void refreshReports(); }
          else { setView("my_reports"); void refreshMyReports(); }
        }}
      />}

      <footer className="app-footer"><span>ReportDesk</span><span>Parsed evidence supports analyst review; it does not prove maliciousness.</span></footer>
    </div>
  );
}

function CaseView({
  detail,
  disposition,
  setDisposition,
  onAssign,
  noteText,
  setNoteText,
  onSaveReview,
  onClaim,
  onSaveNote,
  onRequestContext,
  onDownload,
  contextText,
  setContextText,
  busy,
}: {
  detail: ReportDetail;
  disposition: Disposition;
  setDisposition: (value: Disposition) => void;
  onAssign: (assignee: string) => void;
  noteText: string;
  setNoteText: (value: string) => void;
  onSaveReview: () => void;
  onClaim: () => void;
  onSaveNote: (event: FormEvent<HTMLFormElement>) => void;
  onRequestContext: () => void;
  onDownload: () => void;
  contextText: string;
  setContextText: (value: string) => void;
  busy: boolean;
}) {
  const isResolved = detail.status === "resolved";
  const reportedConcerns = detail.concerns || [];
  const reportedActions = detail.actions_taken || [];
  return (
    <article className="case-content">
      <div className="case-topline">
        <div className="case-id"><span className="case-id-mark"><FileText size={14} /></span>{detail.case_id}<span className="meta-divider">·</span>{formatWhen(detail.created_at)}</div>
        <StatusBadge status={detail.status} />
      </div>
      <h2 className="case-subject">{detail.subject}</h2>
      <div className="case-byline">
        <span><UserRound size={14} />Submitted by account <strong>{detail.reporter_name}</strong></span>
        <span><Clock3 size={14} />{formatAge(detail.created_at)}</span>
      </div>

      {(reportedConcerns.length > 0 || reportedActions.length > 0 || detail.reason) && <section className="reporter-context" aria-label="Reporter context">
        <div className="section-kicker">REPORTER CONTEXT</div>
        {reportedConcerns.length > 0 && <div className="reporter-context-group"><strong>What concerned them</strong><div className="context-chip-list">{reportedConcerns.map((value) => <span className="context-chip" key={value}>{REPORTER_CONCERNS.find((item) => item.value === value)?.label || value}</span>)}</div></div>}
        {reportedActions.length > 0 && <div className="reporter-context-group"><strong>Actions taken</strong><div className="context-chip-list">{reportedActions.map((value) => <span className="context-chip action-chip" key={value}>{REPORTER_ACTIONS.find((item) => item.value === value)?.label || value}</span>)}</div></div>}
        {detail.reason && <div className="reporter-context-note"><strong>Additional details</strong><p>{detail.reason}</p></div>}
      </section>}

      <section className="evidence-section" aria-labelledby="evidence-title">
        <div className="section-heading">
          <div><div className="section-kicker">CASE EVIDENCE</div><h3 id="evidence-title">What the message shows</h3></div>
          <span className="section-count">{detail.findings.length} observations</span>
        </div>
        {detail.findings.length > 0 ? (
          <div className="finding-list">
            {detail.findings.map((finding, index) => (
              <div className="finding-row" key={finding.code}>
                <span className="finding-index">{String(index + 1).padStart(2, "0")}</span>
                <div className="finding-copy"><strong>{finding.title}</strong><span>{finding.detail}</span></div>
                <span className="finding-source">{finding.source}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="neutral-finding"><Info size={15} /><span>No sender mismatch or failed authentication result was found in the headers this parser checks. This does not establish that the email is safe.</span></div>
        )}
        {detail.authentication_results ? (
          <div className="auth-observation">
            <span className="auth-symbol"><ShieldAlert size={15} /></span>
            <div><strong>Authentication-Results header</strong><code>{detail.authentication_results}</code><span>Reported in the submitted headers; not independently verified.</span></div>
          </div>
        ) : (
          <div className="auth-observation muted"><span className="auth-symbol"><Info size={15} /></span><div><strong>No Authentication-Results header found</strong><span>No authentication result was available in the submitted message.</span></div></div>
        )}
      </section>

      <div className="case-two-col">
        <section className="message-card" aria-labelledby="message-title">
          <div className="card-header">
            <div><div className="section-kicker">ORIGINAL EMAIL</div><h3 id="message-title">Message details</h3></div>
            <div className="message-card-actions"><span className="message-untrusted">Untrusted content</span><button className="button button-quiet" type="button" onClick={onDownload} disabled={busy}><Download size={13} />Download .eml</button></div>
          </div>
          <div className="message-fields">
            <div className="message-field"><span>From</span><strong>{detail.from_name ? detail.from_name + " · " : ""}{detail.from_address || "Not provided"}</strong></div>
            <div className="message-field"><span>Reply-To</span><strong>{detail.reply_to || "Not provided"}</strong></div>
            <div className="message-field"><span>Return-Path</span><strong>{detail.return_path || "Not provided"}</strong></div>
            {detail.email_date && <div className="message-field"><span>Date</span><strong>{detail.email_date}</strong></div>}
          </div>
          <div className="message-body">
            <p>{detail.body_text || "No readable text body was found in this message."}</p>
            {detail.links.length > 0 && (
              <div className="link-summary"><Link2 size={14} /><span>Links shown as text · destination not checked</span></div>
            )}
          </div>
          {detail.links.length > 0 && <div className="message-extras"><span className="extra-label">Link domains</span><div className="extra-items">{detail.links.map((link) => <span className="domain-chip" key={link.url}>{link.host}</span>)}</div></div>}
          {detail.attachments.length > 0 && <div className="message-extras"><span className="extra-label">Attachments · names only</span><div className="extra-items">{detail.attachments.map((attachment, index) => <span className="attachment-chip" key={attachment.filename + index}><Paperclip size={12} />{attachment.filename}<small>{formatBytes(attachment.size_bytes)}</small></span>)}</div></div>}
          <div className="message-safety"><ShieldCheck size={14} />Links were not opened. Attachments are listed by metadata only.</div>
        </section>

        <section className="review-card" aria-labelledby="review-title">
          <div className="card-header">
            <div><div className="section-kicker">HUMAN DECISION</div><h3 id="review-title">Analyst review</h3></div>
            <span className="review-avatar">AN</span>
          </div>
          <label className="field-label" htmlFor="assignee">Assigned to</label>
          <select
            id="assignee"
            className="select-control"
            value={detail.assignee || ""}
            onChange={(event) => onAssign(event.target.value)}
            disabled={busy}
          >
            <option value="">Unassigned</option>
            {detail.assignee && !["Demo analyst", "Security analyst"].includes(detail.assignee) && <option value={detail.assignee}>{detail.assignee}</option>}
            <option value="Demo analyst">Demo analyst</option>
            <option value="Security analyst">Security analyst</option>
          </select>
          <label className="field-label" htmlFor="disposition">Assessment</label>
          <select
            id="disposition"
            className="select-control"
            value={disposition}
            onChange={(event) => setDisposition(event.target.value as Disposition)}
            disabled={busy || isResolved}
          >
            <option value="needs_context">Needs more context</option>
            <option value="suspicious">Suspicious</option>
            <option value="benign">Benign</option>
          </select>
          <div className="review-explanation"><Info size={14} /><span>Record your assessment after reviewing the message and evidence. The extracted signals are not a verdict.</span></div>
          {isResolved ? (
            <div className="resolved-summary"><CheckCircle2 size={15} /><span>Assessment recorded: <strong>{dispositionLabel(detail.disposition)}</strong></span><button className="button button-secondary" type="button" onClick={onClaim} disabled={busy}>Reopen case</button></div>
          ) : (
            <div className="review-actions">
              <button className="button button-secondary" type="button" onClick={onClaim} disabled={busy}>Take case</button>
              <button className="button button-primary" type="button" onClick={onSaveReview} disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}Save review</button>
            </div>
          )}
        </section>
      </div>

      <section className="case-messages" aria-labelledby="messages-title">
        <div className="section-heading compact">
          <div><div className="section-kicker">EMPLOYEE FOLLOW-UP</div><h3 id="messages-title">Context request and replies</h3></div>
          <span className="section-count">{detail.messages.length} messages</span>
        </div>
        {detail.messages.length > 0 ? <div className="case-message-list">{detail.messages.map((message) => <article className={message.kind === "context_request" ? "case-message analyst-message" : "case-message employee-message"} key={message.id}>
          <div className="case-message-head"><strong>{message.kind === "context_request" ? "Requested by " : "Reply from "}{message.author}</strong><time>{formatWhen(message.created_at)}</time></div>
          <p>{message.body}</p>
        </article>)}</div> : <p className="empty-followup">No context request has been sent to the reporter.</p>}
        {!isResolved && <div className="context-request-form">
          <label className="field-label" htmlFor="context-request">Ask the reporter for more information</label>
          <textarea id="context-request" value={contextText} onChange={(event) => setContextText(event.target.value)} maxLength={2000} rows={3} placeholder="Write one clear question. The employee will see this in My reports." />
          <button className="button button-secondary" type="button" onClick={onRequestContext} disabled={busy || !contextText.trim()}><MessageSquareText size={14} />Send request and wait</button>
          <small>Internal notes stay private. This request is visible to the employee who submitted the report.</small>
        </div>}
      </section>

      <section className="notes-section" aria-labelledby="notes-title">
        <div className="section-heading compact">
          <div><div className="section-kicker">PRIVATE TO THE REVIEW TEAM</div><h3 id="notes-title">Analyst notes</h3></div>
          <span className="section-count">{detail.notes.length} notes</span>
        </div>
        {detail.notes.length > 0 && (
          <div className="note-list">
            {detail.notes.map((note) => <div className="saved-note" key={note.id}><span className="note-avatar">{note.author.split(" ").map((part) => part[0]).slice(0, 2).join("")}</span><div><div className="saved-note-meta"><strong>{note.author}</strong><span>{formatWhen(note.created_at)}</span></div><p>{note.body}</p></div></div>)}
          </div>
        )}
        {!isResolved && <form className="note-form" onSubmit={onSaveNote}>
          <textarea value={noteText} onChange={(event) => setNoteText(event.target.value)} placeholder="Add an internal note for the review team…" maxLength={2000} aria-label="Internal note" />
          <button className="button button-secondary" type="submit" disabled={busy || !noteText.trim()}><Plus size={14} />Add note</button>
        </form>}
      </section>

      <section className="activity-section" aria-labelledby="activity-title">
        <div className="section-heading compact"><div><div className="section-kicker">AUDIT TRAIL</div><h3 id="activity-title">Case activity</h3></div></div>
        <div className="activity-list">
          {detail.events.map((event) => <div className="activity-row" key={event.id}><span className="activity-mark"><Activity size={13} /></span><span><strong>{event.actor}</strong> {event.action}</span><time>{formatWhen(event.created_at)}</time></div>)}
        </div>
      </section>
    </article>
  );
}

function SignInView({
  error,
  onSignIn,
  authMode,
  localPreview = false,
  previewMessage = "",
  onBack,
}: {
  error: string;
  onSignIn: (email?: string, password?: string) => void | Promise<void>;
  authMode?: "local" | "cognito" | "supabase";
  localPreview?: boolean;
  previewMessage?: string;
  onBack?: () => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const supabaseMode = authMode === "supabase";

  async function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFormError("");
    try {
      await onSignIn(email.trim(), password);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not complete sign in.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="signin-page">
    <div className="signin-card">
      <span className="signin-mark"><Mail size={21} /></span>
      <div className="eyebrow">REPORTDESK WORKSPACE</div>
      <h1>Report suspicious email.<br /><em>Review it with care.</em></h1>
      <p>{supabaseMode ? "Use the account provided by your workspace administrator to enter employee reporting or analyst review." : "Sign in with your organization account to submit a report or open the analyst workspace."}</p>
      {localPreview && <div className="signin-preview-banner"><strong>LOCAL SIGN-IN PREVIEW</strong><span>This shows ReportDesk’s entry screen only. It does not authenticate users or accept passwords; hosted sign-in is configured for deployment.</span></div>}
      {error && <div className="alert alert-error" role="alert"><AlertCircle size={15} />{error}</div>}
      {formError && <div className="alert alert-error" role="alert"><AlertCircle size={15} />{formError}</div>}
      {previewMessage && <div className="signin-preview-message" role="status"><Info size={15} />{previewMessage}</div>}
      {supabaseMode ? <>
        <form className="signin-auth-form" onSubmit={(event) => void submitCredentials(event)}>
          <label>Email address<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required maxLength={254} /></label>
          <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
          <button className="button button-primary signin-button" type="submit" disabled={busy}>{busy ? <><LoaderCircle className="spin" size={16} />Please wait…</> : <>Sign in<ArrowRight size={16} /></>}</button>
        </form>
        <p className="signin-role-hint">Need access? Ask the ReportDesk administrator to provision an account.</p>
      </> : <button className="button button-primary signin-button" type="button" onClick={() => onSignIn()}>Continue to sign in <ArrowRight size={16} /></button>}
      <div className="signin-note"><ShieldCheck size={15} /><span>Your access is managed by your organization. ReportDesk records evidence for human review and does not make a safety verdict.</span></div>
      {localPreview && onBack && <button className="quiet-link signin-preview-back" type="button" onClick={onBack}><ArrowLeft size={13} />Back to local demo</button>}
    </div>
  </main>;
}

function MyReportsView({
  reports,
  selectedCase,
  detail,
  loadingList,
  loadingDetail,
  replyText,
  setReplyText,
  onOpen,
  onRefresh,
  onReply,
  busy,
}: {
  reports: EmployeeReport[];
  selectedCase: string;
  detail: EmployeeReport | null;
  loadingList: boolean;
  loadingDetail: boolean;
  replyText: string;
  setReplyText: (value: string) => void;
  onOpen: (caseId: string) => void;
  onRefresh: () => void;
  onReply: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
}) {
  const lastMessage = detail?.messages.at(-1);
  const awaitingReply = detail?.status === "waiting" && lastMessage?.kind === "context_request";
  return <main className="employee-page">
    <div className="page-heading">
      <div><div className="eyebrow"><Inbox size={14} /> EMPLOYEE REPORTING</div><h1>My reports</h1><p>Check a report’s status and respond if the security team asks for more information.</p></div>
      <button className="button button-secondary" type="button" onClick={onRefresh} disabled={loadingList}><LoaderCircle className={loadingList ? "spin" : ""} size={15} />Refresh</button>
    </div>
    <div className="employee-workbench">
      <aside className="employee-list-panel" aria-label="Your email reports">
        <div className="employee-list-heading"><strong>Your submissions</strong><span>{reports.length}</span></div>
        <div className="employee-report-list" aria-live="polite">
          {loadingList ? <div className="list-empty"><LoaderCircle className="spin" size={18} />Loading reports…</div> : reports.length === 0 ? <div className="list-empty"><Inbox size={19} /><span>You haven’t submitted an email report yet.</span></div> : reports.map((report) => <button key={report.case_id} type="button" className={report.case_id === selectedCase ? "employee-report-row selected" : "employee-report-row"} onClick={() => onOpen(report.case_id)} aria-current={report.case_id === selectedCase ? "true" : undefined}>
            <span className="employee-report-subject">{report.subject}</span><span className="employee-report-id">{report.case_id}</span><StatusBadge status={report.status} />
          </button>)}
        </div>
      </aside>
      <section className="employee-detail" aria-label="Selected report status">
        {loadingDetail ? <div className="case-loading"><LoaderCircle className="spin" size={20} />Loading report…</div> : !detail ? <div className="case-empty"><FileText size={26} /><h2>Report an email to get started</h2><p>Your submitted messages and any security team follow-up will appear here.</p></div> : <article className="employee-case">
          <div className="case-topline"><span className="case-id"><span className="case-id-mark"><FileText size={14} /></span>{detail.case_id}<span className="meta-divider">·</span>{formatWhen(detail.created_at)}</span><StatusBadge status={detail.status} /></div>
          <h2 className="case-subject">{detail.subject}</h2>
          <p className="employee-sender">Reported message from <strong>{detail.from_address || "unknown sender"}</strong></p>
          {detail.status === "resolved" && <div className="resolved-summary"><CheckCircle2 size={15} /><span>Human review recorded: <strong>{dispositionLabel(detail.disposition)}</strong></span></div>}
          <section className="employee-conversation" aria-labelledby="employee-messages-title">
            <div className="section-heading compact"><div><div className="section-kicker">FOLLOW-UP</div><h3 id="employee-messages-title">Security team messages</h3></div></div>
            {detail.messages.length ? <div className="case-message-list">{detail.messages.map((message) => <article className={message.kind === "context_request" ? "case-message analyst-message" : "case-message employee-message"} key={message.id}><div className="case-message-head"><strong>{message.kind === "context_request" ? "Security team · " : "You · "}{message.author}</strong><time>{formatWhen(message.created_at)}</time></div><p>{message.body}</p></article>)}</div> : <p className="empty-followup">There are no follow-up messages for this report yet.</p>}
            {awaitingReply ? <form className="employee-reply-form" onSubmit={onReply}>
              <label className="field-label" htmlFor="employee-reply">Reply to the security team</label>
              <textarea id="employee-reply" value={replyText} onChange={(event) => setReplyText(event.target.value)} maxLength={2000} rows={3} placeholder="Share only the context that helps the team review your report." required />
              <button className="button button-primary" type="submit" disabled={busy || !replyText.trim()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Send size={14} />}Send reply</button>
            </form> : detail.status === "waiting" ? <p className="waiting-hint">The security team is reviewing your report. Sign in again later to check for an update.</p> : null}
          </section>
        </article>}
      </section>
    </div>
    <p className="employee-retention-note"><Info size={14} />ReportDesk does not email status notifications. Sign in here to check updates. Reports and original email files are automatically removed after the configured retention period.</p>
  </main>;
}

function SubmitView({ onBack, onSubmitted }: { onBack: () => void; onSubmitted: (report: ReportSummary) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [reason, setReason] = useState("");
  const [concerns, setConcerns] = useState<ReporterConcern[]>([]);
  const [actionsTaken, setActionsTaken] = useState<ReporterAction[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggleConcern(value: ReporterConcern) {
    setConcerns((current) => {
      if (current.includes(value)) return current.filter((item) => item !== value);
      if (value === "unsure") return [value];
      return [...current.filter((item) => item !== "unsure"), value];
    });
  }

  function toggleAction(value: ReporterAction) {
    setActionsTaken((current) => {
      if (current.includes(value)) return current.filter((item) => item !== value);
      if (value === "nothing_yet" || value === "unsure") return [value];
      return [...current.filter((item) => item !== "nothing_yet" && item !== "unsure"), value];
    });
  }

  function acceptFile(nextFile: File | undefined) {
    setError("");
    if (!nextFile) return;
    if (!nextFile.name.toLowerCase().endsWith(".eml")) {
      setFile(null);
      setError("Please choose an email saved as a .eml file.");
      return;
    }
    if (nextFile.size > MAX_FILE_BYTES) {
      setFile(null);
      setError("The file is larger than the 5 MB limit.");
      return;
    }
    setFile(nextFile);
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    acceptFile(event.target.files?.[0]);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    acceptFile(event.dataTransfer.files?.[0]);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError("Choose an .eml file to continue.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const report = await submitReport({ file, reason: reason.trim(), concerns, actionsTaken });
      onSubmitted(report);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The report could not be submitted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="submit-page">
      <button className="back-link" type="button" onClick={onBack}><ArrowLeft size={15} />Back to analyst desk</button>
      <div className="submit-layout">
        <section className="submit-intro">
          <div className="eyebrow"><Mail size={14} /> EMPLOYEE REPORTING</div>
          <h1>Something in an email<br /><em>doesn’t feel right?</em></h1>
          <p>Send it to your security team for a closer look. ReportDesk will organize the message details for human review.</p>
          <div className="submit-promise"><ShieldCheck size={17} /><span>Your report is a request for review. It is not automatically marked safe or malicious.</span></div>
        </section>

        <form className="submit-form" onSubmit={(event) => void onSubmit(event)}>
          <div className="form-heading"><div><h2>Report an email</h2><p>Attach the original .eml file. Your signed-in organization account will be linked to the report.</p></div><span className="step-count">01 <span>/ 01</span></span></div>
          {error && <div className="alert alert-error" role="alert"><AlertCircle size={16} />{error}</div>}

          <div
            className={dragging ? "dropzone dragging" : "dropzone"}
            onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
            onDrop={onDrop}
          >
            <input ref={fileInput} type="file" accept=".eml,message/rfc822" onChange={onFileChange} aria-label="Choose an email .eml file" />
            {file ? (
              <div className="file-ready">
                <span className="file-icon"><FileText size={20} /></span>
                <span className="file-info"><strong>{file.name}</strong><small>{formatBytes(file.size)} · Ready to submit</small></span>
                <button type="button" className="remove-file" aria-label="Remove selected file" onClick={() => { setFile(null); if (fileInput.current) fileInput.current.value = ""; }}><X size={16} /></button>
              </div>
            ) : (
              <div className="drop-prompt"><span className="upload-icon"><UploadCloud size={21} /></span><strong>Drop your .eml file here</strong><span>or <button type="button" className="browse-link" onClick={() => fileInput.current?.click()}>browse files</button></span><small>Maximum file size 5 MB</small></div>
            )}
          </div>

          <fieldset className="reporter-choice-group">
            <legend>What made you concerned? <small>Select all that apply</small></legend>
            <div className="reporter-choice-grid">{REPORTER_CONCERNS.map((item) => <label className={concerns.includes(item.value) ? "reporter-choice selected" : "reporter-choice"} key={item.value}>
              <input type="checkbox" checked={concerns.includes(item.value)} onChange={() => toggleConcern(item.value)} />
              <span>{item.label}</span>
            </label>)}</div>
          </fieldset>

          <fieldset className="reporter-choice-group action-choice-group">
            <legend>What have you done so far? <small>Select all that apply</small></legend>
            <div className="reporter-choice-grid">{REPORTER_ACTIONS.map((item) => <label className={actionsTaken.includes(item.value) ? "reporter-choice selected" : "reporter-choice"} key={item.value}>
              <input type="checkbox" checked={actionsTaken.includes(item.value)} onChange={() => toggleAction(item.value)} />
              <span>{item.label}</span>
            </label>)}</div>
          </fieldset>

          <label className="form-field reason-field"><span>Anything else the analyst should know? <small>optional</small></span><textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Add context that might help the security team review the message." maxLength={2000} rows={3} /></label>

          <div className="upload-privacy"><Info size={14} /><span>Links are not opened and attachments are not executed. The original message is stored with this report for analyst review.</span></div>
          <button className="button button-primary submit-button" type="submit" disabled={busy || !file}>
            {busy ? <><LoaderCircle className="spin" size={16} />Submitting report…</> : <>Send to security team <ArrowRight size={16} /></>}
          </button>
        </form>
      </div>
    </main>
  );
}

function ReceiptView({
  report,
  trackingInput,
  setTrackingInput,
  trackedStatus,
  onCheckStatus,
  busy,
  error,
  onDismissError,
  onNewReport,
  onHome,
}: {
  report: ReportSummary | null;
  trackingInput: string;
  setTrackingInput: (value: string) => void;
  trackedStatus: ReportStatusReceipt | null;
  onCheckStatus: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  error: string;
  onDismissError: () => void;
  onNewReport: () => void;
  onHome: () => void;
}) {
  const currentStatus = trackedStatus || (report ? {
    case_id: report.case_id,
    status: report.status,
    disposition: report.disposition,
    updated_at: report.updated_at,
  } : null);
  return (
    <main className="receipt-page">
      <div className="receipt-card">
        <div className="receipt-check"><Check size={24} /></div>
        <div className="eyebrow">REPORT RECEIVED</div>
        <h1>Your report is with the security team.</h1>
        <p className="receipt-intro">The message was saved for human review. This receipt confirms submission only; it does not assess whether the email is safe.</p>
        {error && <div className="alert alert-error" role="alert"><AlertCircle size={15} />{error}<button type="button" aria-label="Dismiss error" onClick={onDismissError}><X size={14} /></button></div>}
        {currentStatus && <div className="receipt-status">
          <div><span>Report ID</span><strong>{currentStatus.case_id}</strong></div>
          <div><span>Current status</span><StatusBadge status={currentStatus.status} /></div>
          {currentStatus.disposition && <div><span>Review outcome</span><strong>{dispositionLabel(currentStatus.disposition)}</strong></div>}
        </div>}
        <form className="track-form" onSubmit={onCheckStatus}>
          <label htmlFor="tracking-id">Check another report</label>
          <div><input id="tracking-id" value={trackingInput} onChange={(event) => setTrackingInput(event.target.value)} placeholder="Enter report ID, e.g. RD-24A98C11D372" /><button className="button button-secondary" type="submit" disabled={busy || !trackingInput.trim()}>{busy ? <LoaderCircle className="spin" size={15} /> : "Check status"}</button></div>
        </form>
        <div className="receipt-actions"><button className="button button-primary" type="button" onClick={onNewReport}>Report another email</button><button className="quiet-link" type="button" onClick={onHome}>Return to workspace</button></div>
      </div>
    </main>
  );
}

export default App;
