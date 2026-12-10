import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";

interface ReportDeskStackProps extends cdk.StackProps {
  domainName: string;
  certificateArn: string;
  retentionDays: number;
  uploadRateLimit: number;
}

export class ReportDeskStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ReportDeskStackProps) {
    super(scope, id, props);
    if (!props.domainName || props.domainName.endsWith(".example.com")) {
      cdk.Annotations.of(this).addWarning("Set CDK context domainName to your real HTTPS hostname before deployment.");
    }
    if (!props.certificateArn || props.certificateArn.includes("111111111111")) {
      cdk.Annotations.of(this).addWarning("Set CDK context certificateArn to an issued ACM certificate in the deployment Region.");
    }
    if (!Number.isInteger(props.retentionDays) || props.retentionDays < 7 || props.retentionDays > 365) {
      throw new Error("retentionDays must be an integer from 7 through 365.");
    }
    if (!Number.isInteger(props.uploadRateLimit) || props.uploadRateLimit < 10) {
      throw new Error("uploadRateLimit must be an integer of at least 10 requests per five minutes.");
    }

    const baseUrl = "https://" + props.domainName;
    const retentionDays = props.retentionDays;
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: "application", subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: "database", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    const emailKey = new kms.Key(this, "EmailKey", {
      description: "Encrypt ReportDesk original email files in S3.",
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const emailBucket = new s3.Bucket(this, "OriginalEmailBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: emailKey,
      bucketKeyEnabled: true,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      versioned: false,
      lifecycleRules: [{ id: "RawEmailExpiryBackstop", prefix: "reports/", expiration: cdk.Duration.days(retentionDays + 14) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      autoDeleteObjects: false,
    });

    const databaseKey = new kms.Key(this, "DatabaseKey", {
      description: "Encrypt ReportDesk PostgreSQL storage and backups.",
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const database = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16_13 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.BURSTABLE3, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      credentials: rds.Credentials.fromGeneratedSecret("reportdesk"),
      databaseName: "reportdesk",
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageEncrypted: true,
      storageEncryptionKey: databaseKey,
      backupRetention: cdk.Duration.days(7),
      deleteAutomatedBackups: false,
      deletionProtection: true,
      multiAz: false,
      publiclyAccessible: false,
      autoMinorVersionUpgrade: true,
      cloudwatchLogsExports: ["postgresql"],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const userPool = new cognito.UserPool(this, "UserPool", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      autoVerify: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
        requireSymbols: true,
        tempPasswordValidity: cdk.Duration.days(3),
      },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      standardAttributes: { email: { required: true, mutable: true } },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    userPool.addGroup("Employees", { groupName: "Employees", description: "Organization users who can report and follow their own cases." });
    userPool.addGroup("Analysts", { groupName: "Analysts", description: "Security analysts who can triage all reported cases." });
    userPool.addGroup("Admins", { groupName: "Admins", description: "Security workspace administrators with analyst access." });
    const domainPrefix = String(
      this.node.tryGetContext("cognitoDomainPrefix") || cdk.Fn.join("-", ["reportdesk", cdk.Aws.ACCOUNT_ID]),
    );
    userPool.addDomain("ManagedLoginDomain", { cognitoDomain: { domainPrefix } });
    const client = userPool.addClient("WebClient", {
      generateSecret: false,
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [baseUrl + "/auth/callback"],
        logoutUrls: [baseUrl + "/"],
      },
      accessTokenValidity: cdk.Duration.minutes(60),
      idTokenValidity: cdk.Duration.minutes(60),
      refreshTokenValidity: cdk.Duration.days(1),
    });
    const cognitoDomain = cdk.Fn.join("", [domainPrefix, ".auth.", cdk.Aws.REGION, ".amazoncognito.com"]);
    const cognitoIssuer = cdk.Fn.join("", ["https://cognito-idp.", cdk.Aws.REGION, ".amazonaws.com/", userPool.userPoolId]);

    const albSecurityGroup = new ec2.SecurityGroup(this, "LoadBalancerSecurityGroup", { vpc, description: "Public HTTPS only; HTTP redirects to HTTPS." });
    albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "HTTP to HTTPS redirect");
    albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS ReportDesk traffic");
    const alb = new elbv2.ApplicationLoadBalancer(this, "LoadBalancer", {
      vpc,
      internetFacing: true,
      securityGroup: albSecurityGroup,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      dropInvalidHeaderFields: true,
      deletionProtection: true,
    });
    const certificate = acm.Certificate.fromCertificateArn(this, "Certificate", props.certificateArn);
    const https = alb.addListener("HttpsListener", {
      port: 443,
      certificates: [certificate],
      sslPolicy: elbv2.SslPolicy.TLS12_EXT,
      open: false,
    });
    alb.addListener("HttpRedirect", {
      port: 80,
      open: false,
      defaultAction: elbv2.ListenerAction.redirect({ protocol: "HTTPS", port: "443", permanent: true }),
    });

    const apiSecurityGroup = new ec2.SecurityGroup(this, "ApiSecurityGroup", { vpc, description: "API ingress only from the application load balancer." });
    const webSecurityGroup = new ec2.SecurityGroup(this, "WebSecurityGroup", { vpc, description: "Web ingress only from the application load balancer." });
    apiSecurityGroup.addIngressRule(albSecurityGroup, ec2.Port.tcp(8000));
    webSecurityGroup.addIngressRule(albSecurityGroup, ec2.Port.tcp(8080));

    const apiTask = new ecs.FargateTaskDefinition(this, "ApiTask", {
      cpu: 512,
      memoryLimitMiB: 1024,
      runtimePlatform: { operatingSystemFamily: ecs.OperatingSystemFamily.LINUX, cpuArchitecture: ecs.CpuArchitecture.X86_64 },
    });
    emailBucket.grantReadWrite(apiTask.taskRole, "reports/*");
    emailKey.grantEncryptDecrypt(apiTask.taskRole);
    const databaseSecret = database.secret;
    if (!databaseSecret) throw new Error("RDS did not create the expected Secrets Manager credential.");
    const apiLogs = new logs.LogGroup(this, "ApiLogs", { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.RETAIN });
    const apiContainer = apiTask.addContainer("reportdesk-api", {
      image: ecs.ContainerImage.fromAsset(path.resolve(__dirname, "../../backend")),
      logging: ecs.LogDrivers.awsLogs({ logGroup: apiLogs, streamPrefix: "api" }),
      environment: {
        APP_ENV: "production",
        AUTH_MODE: "cognito",
        EMAIL_STORAGE: "s3",
        UPLOAD_BUCKET: emailBucket.bucketName,
        S3_KMS_KEY_ARN: emailKey.keyArn,
        DB_HOST: database.dbInstanceEndpointAddress,
        DB_NAME: "reportdesk",
        DB_USER: "reportdesk",
        RETENTION_DAYS: String(retentionDays),
        DEMO_SEED: "false",
        CORS_ORIGINS: "",
        COGNITO_ISSUER: cognitoIssuer,
        COGNITO_CLIENT_ID: client.userPoolClientId,
        COGNITO_DOMAIN: "https://" + cognitoDomain,
        PUBLIC_BASE_URL: baseUrl,
      },
      secrets: { DB_PASSWORD: ecs.Secret.fromSecretsManager(databaseSecret, "password") },
      healthCheck: {
        command: ["CMD-SHELL", "python -c \"import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health/live', timeout=2)\" || exit 1"],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(4),
        startPeriod: cdk.Duration.seconds(25),
        retries: 3,
      },
      stopTimeout: cdk.Duration.seconds(30),
    });
    apiContainer.addPortMappings({ containerPort: 8000, protocol: ecs.Protocol.TCP });
    const apiService = new ecs.FargateService(this, "ApiService", {
      cluster,
      taskDefinition: apiTask,
      desiredCount: 1,
      assignPublicIp: false,
      securityGroups: [apiSecurityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      enableExecuteCommand: false,
      circuitBreaker: { rollback: true },
      deploymentController: { type: ecs.DeploymentControllerType.ECS },
      healthCheckGracePeriod: cdk.Duration.seconds(90),
    });
    database.connections.allowDefaultPortFrom(apiService, "ReportDesk API to private PostgreSQL");

    const webTask = new ecs.FargateTaskDefinition(this, "WebTask", {
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: { operatingSystemFamily: ecs.OperatingSystemFamily.LINUX, cpuArchitecture: ecs.CpuArchitecture.X86_64 },
    });
    const webLogs = new logs.LogGroup(this, "WebLogs", { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.RETAIN });
    const webContainer = webTask.addContainer("reportdesk-web", {
      image: ecs.ContainerImage.fromAsset(path.resolve(__dirname, "../../frontend")),
      logging: ecs.LogDrivers.awsLogs({ logGroup: webLogs, streamPrefix: "web" }),
      healthCheck: {
        command: ["CMD-SHELL", "wget --quiet --tries=1 --spider http://127.0.0.1:8080/health || exit 1"],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(4),
        startPeriod: cdk.Duration.seconds(15),
        retries: 3,
      },
    });
    webContainer.addPortMappings({ containerPort: 8080, protocol: ecs.Protocol.TCP });
    const webService = new ecs.FargateService(this, "WebService", {
      cluster,
      taskDefinition: webTask,
      desiredCount: 1,
      assignPublicIp: false,
      securityGroups: [webSecurityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      enableExecuteCommand: false,
      circuitBreaker: { rollback: true },
      deploymentController: { type: ecs.DeploymentControllerType.ECS },
      healthCheckGracePeriod: cdk.Duration.seconds(60),
    });

    const apiTarget = new elbv2.ApplicationTargetGroup(this, "ApiTargetGroup", {
      vpc,
      port: 8000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      targets: [apiService.loadBalancerTarget({ containerName: "reportdesk-api", containerPort: 8000 })],
      healthCheck: { path: "/api/health/ready", healthyHttpCodes: "200", interval: cdk.Duration.seconds(30), timeout: cdk.Duration.seconds(5) },
      deregistrationDelay: cdk.Duration.seconds(15),
    });
    const webTarget = new elbv2.ApplicationTargetGroup(this, "WebTargetGroup", {
      vpc,
      port: 8080,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      targets: [webService.loadBalancerTarget({ containerName: "reportdesk-web", containerPort: 8080 })],
      healthCheck: { path: "/health", healthyHttpCodes: "200", interval: cdk.Duration.seconds(30), timeout: cdk.Duration.seconds(5) },
      deregistrationDelay: cdk.Duration.seconds(10),
    });
    https.addTargetGroups("ApiPath", {
      targetGroups: [apiTarget],
      conditions: [elbv2.ListenerCondition.pathPatterns(["/api/*"])],
      priority: 10,
    });
    https.addAction("DefaultWeb", { action: elbv2.ListenerAction.forward([webTarget]) });

    const isUploadRequest = { andStatement: { statements: [
      { byteMatchStatement: { fieldToMatch: { method: {} }, positionalConstraint: "EXACTLY", searchString: "POST", textTransformations: [{ priority: 0, type: "NONE" }] } },
      { byteMatchStatement: { fieldToMatch: { uriPath: {} }, positionalConstraint: "EXACTLY", searchString: "/api/reports", textTransformations: [{ priority: 0, type: "NONE" }] } },
    ] } };
    const rateLimitAcl = new wafv2.CfnWebACL(this, "WebAcl", {
      name: "reportdesk-web-acl",
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "ReportDeskWebAcl", sampledRequestsEnabled: true },
      rules: [
        {
          name: "SubmissionRateLimit",
          priority: 0,
          action: { block: {} },
          statement: { rateBasedStatement: {
            aggregateKeyType: "IP",
            limit: props.uploadRateLimit,
            scopeDownStatement: isUploadRequest,
          } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "ReportDeskSubmissionRate", sampledRequestsEnabled: true },
        },
        {
          name: "CommonWebThreats",
          priority: 1,
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: {
            vendorName: "AWS",
            name: "AWSManagedRulesCommonRuleSet",
            scopeDownStatement: { notStatement: { statement: isUploadRequest } },
          } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "ReportDeskCommonRules", sampledRequestsEnabled: true },
        },
      ],
    });
    new wafv2.CfnWebACLAssociation(this, "WebAclAssociation", { resourceArn: alb.loadBalancerArn, webAclArn: rateLimitAcl.attrArn });

    const retentionRule = new events.Rule(this, "DailyRetention", {
      description: "Remove expired cases and original email objects per the configured retention period.",
      schedule: events.Schedule.cron({ minute: "15", hour: "3" }),
    });
    retentionRule.addTarget(new targets.EcsTask({
      cluster,
      taskDefinition: apiTask,
      taskCount: 1,
      launchType: ecs.LaunchType.FARGATE,
      assignPublicIp: false,
      subnetSelection: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [apiSecurityGroup],
      containerOverrides: [{ containerName: "reportdesk-api", command: ["python", "-m", "app.retention"] }],
      platformVersion: ecs.FargatePlatformVersion.LATEST,
    }));

    new cdk.CfnOutput(this, "ApplicationUrl", { value: baseUrl, description: "Set your DNS record to the ALB DNS name shown by the AWS console or stack output." });
    new cdk.CfnOutput(this, "LoadBalancerDnsName", { value: alb.loadBalancerDnsName });
    new cdk.CfnOutput(this, "CognitoUserPoolId", { value: userPool.userPoolId });
    new cdk.CfnOutput(this, "CognitoAppClientId", { value: client.userPoolClientId });
    new cdk.CfnOutput(this, "CognitoHostedUiDomain", { value: "https://" + cognitoDomain });
    new cdk.CfnOutput(this, "OriginalEmailBucketName", { value: emailBucket.bucketName });
    new cdk.CfnOutput(this, "DatabaseSecretArn", { value: databaseSecret.secretArn });
    new cdk.CfnOutput(this, "RetentionDays", { value: String(retentionDays) });
  }
}
