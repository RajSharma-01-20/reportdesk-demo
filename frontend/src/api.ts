import type {
  Disposition,
  EmployeeReport,
  ReportDetail,
  ReportStatus,
  ReportStatusReceipt,
  ReportSummary,
  ReporterAction,
  ReporterConcern,
} from "./types";
import { getAccessToken, notifyUnauthorized } from "./auth";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    const headers = new Headers(init?.headers);
    const token = getAccessToken();
    if (token) headers.set("Authorization", "Bearer " + token);
    response = await fetch(API_BASE + path, { ...init, headers, cache: "no-store" });
  } catch {
    throw new Error("ReportDesk API is unavailable. Start the backend and try again.");
  }
  if (!response.ok) {
    if (response.status === 401) notifyUnauthorized();
    const payload = await response.json().catch(() => null) as { detail?: string } | null;
    throw new Error(payload?.detail || "Request failed (" + response.status + ").");
  }
  return response.json() as Promise<T>;
}

export async function getMyReports(): Promise<EmployeeReport[]> {
  const result = await request<{ items: EmployeeReport[] }>("/api/my/reports");
  return result.items;
}

export function getMyReport(caseId: string): Promise<EmployeeReport> {
  return request<EmployeeReport>("/api/my/reports/" + encodeURIComponent(caseId));
}

export async function getReports(): Promise<ReportSummary[]> {
  const result = await request<{ items: ReportSummary[] }>("/api/reports");
  return result.items;
}

export function getReport(caseId: string): Promise<ReportDetail> {
  return request<ReportDetail>("/api/reports/" + encodeURIComponent(caseId));
}

export function getReportStatus(caseId: string): Promise<ReportStatusReceipt> {
  return request<ReportStatusReceipt>("/api/reports/" + encodeURIComponent(caseId) + "/status");
}

export async function submitReport(input: {
  file: File;
  reason: string;
  concerns: ReporterConcern[];
  actionsTaken: ReporterAction[];
}): Promise<ReportSummary> {
  const body = new FormData();
  body.set("file", input.file);
  body.set("reason", input.reason);
  input.concerns.forEach((concern) => body.append("concerns", concern));
  input.actionsTaken.forEach((action) => body.append("actions_taken", action));
  return request<ReportSummary>("/api/reports", { method: "POST", body });
}

export function updateReport(
  caseId: string,
  update: { status?: ReportStatus; disposition?: Disposition | null; assignee?: string },
): Promise<ReportDetail> {
  return request<ReportDetail>("/api/reports/" + encodeURIComponent(caseId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
}

export function addNote(caseId: string, body: string): Promise<ReportDetail> {
  return request<ReportDetail>("/api/reports/" + encodeURIComponent(caseId) + "/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export function requestContext(caseId: string, body: string): Promise<ReportDetail> {
  return request<ReportDetail>("/api/reports/" + encodeURIComponent(caseId) + "/context-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export function addEmployeeMessage(caseId: string, body: string): Promise<EmployeeReport> {
  return request<EmployeeReport>("/api/my/reports/" + encodeURIComponent(caseId) + "/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
}

export async function downloadOriginal(caseId: string, filename: string): Promise<void> {
  const token = getAccessToken();
  const headers = new Headers();
  if (token) headers.set("Authorization", "Bearer " + token);
  const response = await fetch(API_BASE + "/api/reports/" + encodeURIComponent(caseId) + "/original", { headers, cache: "no-store" });
  if (!response.ok) {
    if (response.status === 401) notifyUnauthorized();
    const payload = await response.json().catch(() => null) as { detail?: string } | null;
    throw new Error(payload?.detail || "The original email could not be retrieved.");
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await response.blob());
  link.download = filename || "reported-message.eml";
  link.click();
  URL.revokeObjectURL(link.href);
}
