import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

const report = {
  id: "report-1",
  case_id: "RD-123456789ABC",
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
  reporter_name: "Alex Morgan",
  reason: "I did not expect this request.",
  filename: "payroll.eml",
  size_bytes: 100,
  subject: "Confirm your payroll profile",
  from_name: "Payroll desk",
  from_address: "payroll@example.test",
  reply_to: "payroll-help@example.test",
  return_path: "bounce@mailer.example.test",
  email_date: "Tue, 09 Dec 2026 10:00:00 +0000",
  authentication_results: "spf=softfail",
  links: [{ url: "https://payroll.example.test", host: "payroll.example.test" }],
  attachments: [],
  findings: [{ code: "spf_softfail", title: "SPF result recorded as softfail", detail: "Header value only.", source: "Authentication-Results header", kind: "review" }],
  status: "new" as const,
  disposition: null,
  assignee: "",
};

const employeeReport = {
  case_id: report.case_id,
  created_at: report.created_at,
  updated_at: report.updated_at,
  subject: report.subject,
  from_address: report.from_address,
  status: "waiting" as const,
  disposition: "needs_context" as const,
  messages: [{
    id: "message-1",
    created_at: report.updated_at,
    author: "Demo analyst",
    kind: "context_request" as const,
    body: "Were you expecting a payroll update today?",
  }],
};

const detail = {
  ...report,
  body_text: "Please confirm your payroll profile.",
  notes: [],
  events: [{ id: "event-1", created_at: report.created_at, actor: "Demo employee", action: "Submitted email report" }],
  messages: [],
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("ReportDesk role workflows", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
  });

  beforeEach(() => {
    let role = "analyst";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
      const token = new Headers(init?.headers).get("Authorization") || "";
      if (url.pathname === "/api/auth/config") return json({ mode: "local" });
      if (url.pathname === "/api/me") {
        role = token.endsWith("local-employee") ? "employee" : "analyst";
        return json({ sub: role === "employee" ? "local-demo-employee" : "local-demo-analyst", username: role === "employee" ? "Demo employee" : "Demo analyst", role });
      }
      if (url.pathname === "/api/reports" && (!init?.method || init.method === "GET")) return json({ items: [report], total: 1 });
      if (url.pathname === "/api/reports" && init?.method === "POST") return json(report, 201);
      if (url.pathname === "/api/reports/" + report.case_id && (!init?.method || init.method === "GET")) return json(detail);
      if (url.pathname === "/api/reports/" + report.case_id + "/context-requests") return json({ ...detail, status: "waiting", disposition: "needs_context", messages: employeeReport.messages }, 201);
      if (url.pathname === "/api/my/reports") return json({ items: [employeeReport], total: 1 });
      if (url.pathname === "/api/my/reports/" + report.case_id) return json(employeeReport);
      return json({ detail: "Unexpected test request: " + url.pathname }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  it("shows evidence and lets an analyst send a visible context request", async () => {
    render(<App />);
    expect(await screen.findByText("Analyst desk")).toBeInTheDocument();
    expect(await screen.findByText("SPF result recorded as softfail")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Ask the reporter for more information"), { target: { value: "Were you expecting this email?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send request and wait" }));
    expect(await screen.findByText("Were you expecting a payroll update today?")).toBeInTheDocument();
    expect(screen.getByText("Context request sent. The report is now waiting for the employee.")).toBeInTheDocument();
  });

  it("shows employees their own report page instead of the analyst queue", async () => {
    render(<App />);
    await screen.findByText("Analyst desk");
    fireEvent.change(screen.getByLabelText("Demo role"), { target: { value: "employee" } });
    expect(await screen.findByRole("heading", { name: "My reports" })).toBeInTheDocument();
    expect(await screen.findByText("Were you expecting a payroll update today?")).toBeInTheDocument();
    expect(screen.queryByText("Analyst desk")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send reply" })).toBeInTheDocument();
  });

  it("accepts an .eml submission and displays a receipt", async () => {
    render(<App />);
    await screen.findByText("Analyst desk");
    fireEvent.click(screen.getByRole("button", { name: "Report an email" }));
    fireEvent.change(screen.getByLabelText("Choose an email .eml file"), {
      target: { files: [new File(["From: sender@example.test\n\nHello"], "message.eml", { type: "message/rfc822" })] },
    });
    expect(screen.queryByLabelText("Your name")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send to security team" }));
    expect(await screen.findByRole("heading", { name: "Your report is with the security team." })).toBeInTheDocument();
    expect(screen.getByText("RD-123456789ABC")).toBeInTheDocument();
  });

  it("shows a local sign-in preview without pretending to authenticate", async () => {
    window.history.replaceState({}, "", "/?preview=signin");
    render(<App />);
    expect(await screen.findByText("LOCAL SIGN-IN PREVIEW")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to sign in" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue to sign in" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Hosted sign-in is not connected in this local preview");
    fireEvent.click(screen.getByRole("button", { name: "Back to local demo" }));
    expect(await screen.findByText("Analyst desk")).toBeInTheDocument();
  });

  it("renders the hosted employee and analyst sign-in form", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({
      mode: "supabase",
      url: "https://reportdesk-demo.supabase.co",
      anon_key: "public-test-key",
    })));
    render(<App />);
    expect(await screen.findByLabelText("Email address")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByText("Need access? Ask the ReportDesk administrator to provision an account.")).toBeInTheDocument();
    expect(screen.queryByText("New employee? Create an account")).not.toBeInTheDocument();
  });
});
