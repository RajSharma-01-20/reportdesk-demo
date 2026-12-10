#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { ReportDeskStack } from "../lib/reportdesk-stack";

const app = new cdk.App();
const domainName = String(app.node.tryGetContext("domainName") || "reportdesk.example.com");
const certificateArn = String(app.node.tryGetContext("certificateArn") || "arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000");
const retentionDays = Number(app.node.tryGetContext("retentionDays") || 90);
const uploadRateLimit = Number(app.node.tryGetContext("uploadRateLimit") || 60);

new ReportDeskStack(app, "ReportDeskStack", {
  domainName,
  certificateArn,
  retentionDays,
  uploadRateLimit,
});
