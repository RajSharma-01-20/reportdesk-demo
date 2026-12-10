import * as assert from "node:assert/strict";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { ReportDeskStack } from "../lib/reportdesk-stack";

const app = new cdk.App();
const stack = new ReportDeskStack(app, "TestReportDeskStack", {
  env: { account: "111111111111", region: "us-east-1" },
  domainName: "reportdesk.example.com",
  certificateArn: "arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000",
  retentionDays: 90,
  uploadRateLimit: 60,
});
const template = Template.fromStack(stack);
const resources = template.toJSON().Resources as Record<string, { Type: string; Properties?: Record<string, unknown> }>;

template.resourceCountIs("AWS::ECS::Service", 2);
template.resourceCountIs("AWS::RDS::DBInstance", 1);
template.resourceCountIs("AWS::Cognito::UserPool", 1);
template.resourceCountIs("AWS::WAFv2::WebACL", 1);
template.hasResourceProperties("AWS::RDS::DBInstance", { PubliclyAccessible: false, StorageEncrypted: true, DeletionProtection: true });
template.hasResourceProperties("AWS::Cognito::UserPool", { AdminCreateUserConfig: { AllowAdminCreateUserOnly: true }, MfaConfiguration: "ON" });
template.hasResourceProperties("AWS::S3::Bucket", { PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } });
template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", { Port: 80, Protocol: "HTTP" });

const apiTask = Object.values(resources).find((resource) => resource.Type === "AWS::ECS::TaskDefinition" && JSON.stringify(resource.Properties).includes("APP_ENV"));
assert.ok(apiTask, "an API task definition exists");
assert.match(JSON.stringify(apiTask.Properties), /COGNITO/);
assert.match(JSON.stringify(apiTask.Properties), /S3_KMS_KEY_ARN/);
const webAcl = Object.values(resources).find((resource) => resource.Type === "AWS::WAFv2::WebACL");
assert.ok(webAcl, "a regional WAF web ACL exists");
const commonRule = JSON.stringify(webAcl.Properties?.Rules).split("CommonWebThreats")[1];
assert.ok(commonRule, "the managed common rule group is configured");
assert.match(commonRule, /NotStatement.*AndStatement/s, "only a matching upload request is excluded from the managed rule group");
assert.match(commonRule, /"SearchString":"POST"/);
assert.match(commonRule, /"SearchString":"\/api\/reports"/);
assert.ok(Object.values(resources).some((resource) => resource.Type === "AWS::Events::Rule"), "daily retention task is scheduled");
console.log("ReportDesk AWS stack assertions passed.");
