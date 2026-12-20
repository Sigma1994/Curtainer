export type EnvVarGroup =
  | 'Core & AI'
  | 'PostgreSQL (Cloud SQL)'
  | 'Auth & Security'
  | 'Cloudinary Media'
  | 'Safaricom Daraja (M-Pesa)'
  | 'Meta WhatsApp Cloud'
  | "Africa's Talking SMS"
  | 'Dev / Runtime';

export interface EnvVarDoc {
  key: string;
  group: EnvVarGroup;
  requirement: 'Required' | 'Recommended' | 'Optional' | 'Migration only' | 'Dev only';
  example: string;
  whereToGet: string;
  purpose: string;
}

export interface GuideStep {
  stepNumber: string;
  title: string;
  /** Short, direct 1-line click/action instructions in exact order */
  actions: string[];
  /** Exact env variable key(s) set during this step */
  keysToSet?: string[];
  /** One-line confirmation check */
  check: string;
}

export interface SetupChapter {
  id: string;
  number: string;
  title: string;
  estimatedTime: string;
  goal: string;
  steps: GuideStep[];
  commands?: Array<{ label: string; code: string }>;
  relatedGroup?: EnvVarGroup;
}

export interface WebhookEndpointDoc {
  method: 'GET' | 'POST';
  path: string;
  auth: string;
  purpose: string;
}

export const ENV_VAR_GROUPS: EnvVarGroup[] = [
  'Core & AI',
  'PostgreSQL (Cloud SQL)',
  'Auth & Security',
  'Cloudinary Media',
  'Safaricom Daraja (M-Pesa)',
  'Meta WhatsApp Cloud',
  "Africa's Talking SMS",
  'Dev / Runtime',
];

export const ALL_ENV_VARS: EnvVarDoc[] = [
  // Core & AI
  {
    key: 'APP_URL',
    group: 'Core & AI',
    requirement: 'Required',
    example: 'https://alnooratelier.co.ke',
    whereToGet: 'Your live custom domain (no trailing slash).',
    purpose: 'Used for M-Pesa callback URLs and links in WhatsApp/SMS.',
  },
  {
    key: 'GEMINI_API_KEY',
    group: 'Core & AI',
    requirement: 'Required',
    example: 'AIzaSy...',
    whereToGet: 'aistudio.google.com -> Get API key.',
    purpose: 'Parses WhatsApp photos/text and answers executive Q&A.',
  },
  {
    key: 'NODE_ENV',
    group: 'Core & AI',
    requirement: 'Required',
    example: 'production',
    whereToGet: 'Set manually on live server/host.',
    purpose: 'Turns on strict webhook signature checks and dist/ serving.',
  },
  {
    key: 'PORT',
    group: 'Core & AI',
    requirement: 'Optional',
    example: '3000',
    whereToGet: 'Set automatically by Cloud Run / AI Studio.',
    purpose: 'HTTP port for Express (defaults to 3000).',
  },

  // PostgreSQL (Cloud SQL)
  {
    key: 'SQL_HOST',
    group: 'PostgreSQL (Cloud SQL)',
    requirement: 'Required',
    example: '/cloudsql/steam-courier-6k4jk:europe-west2:ai-studio-2bc50ab8',
    whereToGet: 'Google Cloud -> Cloud SQL -> ai-studio-2bc50ab8.',
    purpose: 'PostgreSQL host or Unix socket path.',
  },
  {
    key: 'SQL_DB_NAME',
    group: 'PostgreSQL (Cloud SQL)',
    requirement: 'Required',
    example: 'alnoor_atelier',
    whereToGet: 'Cloud SQL -> Databases tab.',
    purpose: 'Database holding all 14 tables.',
  },
  {
    key: 'SQL_USER',
    group: 'PostgreSQL (Cloud SQL)',
    requirement: 'Required',
    example: 'app_runtime_user',
    whereToGet: 'Cloud SQL -> Users tab.',
    purpose: 'Runtime DB username.',
  },
  {
    key: 'SQL_PASSWORD',
    group: 'PostgreSQL (Cloud SQL)',
    requirement: 'Required',
    example: '(strong random password)',
    whereToGet: 'Cloud SQL -> Users tab.',
    purpose: 'Runtime DB password.',
  },
  {
    key: 'SQL_ADMIN_USER',
    group: 'PostgreSQL (Cloud SQL)',
    requirement: 'Migration only',
    example: 'postgres',
    whereToGet: 'Cloud SQL -> Users tab (admin).',
    purpose: 'Used only by drizzle-kit push.',
  },
  {
    key: 'SQL_ADMIN_PASSWORD',
    group: 'PostgreSQL (Cloud SQL)',
    requirement: 'Migration only',
    example: '(admin password)',
    whereToGet: 'Cloud SQL -> Users tab (admin).',
    purpose: 'Admin password for drizzle-kit push.',
  },

  // Auth & Security
  {
    key: 'OWNER_EMAILS',
    group: 'Auth & Security',
    requirement: 'Recommended',
    example: 'David.Ndara@gmail.com,owner@alnooratelier.co.ke',
    whereToGet: 'Your Google account email(s), comma-separated.',
    purpose: 'Auto-grants owner role on Google Sign-In.',
  },
  {
    key: 'EXECUTIVE_ADMIN_PASSCODE',
    group: 'Auth & Security',
    requirement: 'Recommended',
    example: '(16+ char strong password)',
    whereToGet: 'Generate in a password manager.',
    purpose: 'Locks hidden /executive vault.',
  },
  {
    key: 'EXECUTIVE_SESSION_SECRET',
    group: 'Auth & Security',
    requirement: 'Recommended',
    example: '(output of openssl rand -hex 32)',
    whereToGet: 'Run: openssl rand -hex 32',
    purpose: 'Keeps /executive logins valid after restarts.',
  },
  {
    key: 'CRON_SECRET',
    group: 'Auth & Security',
    requirement: 'Required',
    example: '(output of openssl rand -hex 32)',
    whereToGet: 'Run: openssl rand -hex 32',
    purpose: 'Protects POST /api/internal/daily-summary/run.',
  },

  // Cloudinary Media
  {
    key: 'CLOUDINARY_CLOUD_NAME',
    group: 'Cloudinary Media',
    requirement: 'Required',
    example: 'alnoor-nairobi',
    whereToGet: 'cloudinary.com -> Dashboard -> Cloud Name.',
    purpose: 'Your Cloudinary storage bucket name.',
  },
  {
    key: 'CLOUDINARY_API_KEY',
    group: 'Cloudinary Media',
    requirement: 'Required',
    example: '123456789012345',
    whereToGet: 'cloudinary.com -> Settings -> API Keys.',
    purpose: 'Authenticates server photo uploads.',
  },
  {
    key: 'CLOUDINARY_API_SECRET',
    group: 'Cloudinary Media',
    requirement: 'Required',
    example: '(reveal on API Keys page)',
    whereToGet: 'cloudinary.com -> Settings -> API Keys -> Reveal.',
    purpose: 'Signs uploads server-side.',
  },
  {
    key: 'CLOUDINARY_FOLDER',
    group: 'Cloudinary Media',
    requirement: 'Optional',
    example: 'al-noor-atelier',
    whereToGet: 'Optional — choose any folder name.',
    purpose: 'Groups uploaded photos into one folder.',
  },

  // Safaricom Daraja (M-Pesa)
  {
    key: 'DARAJA_ENV',
    group: 'Safaricom Daraja (M-Pesa)',
    requirement: 'Required',
    example: 'sandbox  or  production',
    whereToGet: 'Set manually.',
    purpose: 'Switches between Daraja test and live servers.',
  },
  {
    key: 'DARAJA_CONSUMER_KEY',
    group: 'Safaricom Daraja (M-Pesa)',
    requirement: 'Required',
    example: '(from My Apps)',
    whereToGet: 'developer.safaricom.co.ke -> My Apps -> Consumer Key.',
    purpose: 'Safaricom OAuth login key.',
  },
  {
    key: 'DARAJA_CONSUMER_SECRET',
    group: 'Safaricom Daraja (M-Pesa)',
    requirement: 'Required',
    example: '(from My Apps)',
    whereToGet: 'developer.safaricom.co.ke -> My Apps -> Consumer Secret.',
    purpose: 'Safaricom OAuth login secret.',
  },
  {
    key: 'DARAJA_SHORTCODE',
    group: 'Safaricom Daraja (M-Pesa)',
    requirement: 'Required',
    example: '174379 (sandbox)  or  522533 (live)',
    whereToGet: 'Safaricom M-Pesa Business Portal.',
    purpose: 'Paybill or Till number receiving payments.',
  },
  {
    key: 'DARAJA_PASSKEY',
    group: 'Safaricom Daraja (M-Pesa)',
    requirement: 'Required',
    example: '(issued after Go-Live)',
    whereToGet: 'Safaricom Go-Live confirmation email.',
    purpose: 'Signs Lipa na M-Pesa STK Push prompts.',
  },
  {
    key: 'DARAJA_CALLBACK_URL',
    group: 'Safaricom Daraja (M-Pesa)',
    requirement: 'Optional',
    example: 'https://alnooratelier.co.ke/api/mpesa/callback',
    whereToGet: 'Leave blank to use ${APP_URL}/api/mpesa/callback.',
    purpose: 'Optional override for STK callback URL.',
  },

  // Meta WhatsApp Cloud
  {
    key: 'WHATSAPP_VERIFY_TOKEN',
    group: 'Meta WhatsApp Cloud',
    requirement: 'Required',
    example: '(any random 24+ char string)',
    whereToGet: 'Create yourself; paste same value in Meta Webhook.',
    purpose: 'Verifies Meta webhook handshake.',
  },
  {
    key: 'META_APP_SECRET',
    group: 'Meta WhatsApp Cloud',
    requirement: 'Required',
    example: '(from Basic Settings)',
    whereToGet: 'developers.facebook.com -> App Settings -> Basic.',
    purpose: 'Checks X-Hub-Signature-256 on incoming webhooks.',
  },
  {
    key: 'WHATSAPP_ACCESS_TOKEN',
    group: 'Meta WhatsApp Cloud',
    requirement: 'Required',
    example: 'EAAG... (permanent token)',
    whereToGet: 'Meta Business Settings -> System Users -> Generate Token.',
    purpose: 'Sends outbound WhatsApp replies & briefings.',
  },
  {
    key: 'WHATSAPP_PHONE_NUMBER_ID',
    group: 'Meta WhatsApp Cloud',
    requirement: 'Required',
    example: '104928374651920',
    whereToGet: 'Meta App -> WhatsApp -> API Setup.',
    purpose: 'Identifies your WhatsApp Business sender line.',
  },

  // Africa's Talking SMS
  {
    key: 'AFRICASTALKING_USERNAME',
    group: "Africa's Talking SMS",
    requirement: 'Required',
    example: 'sandbox  or  live username',
    whereToGet: 'account.africastalking.com -> Create live app.',
    purpose: 'Account used to send SMS OTPs & waybills.',
  },
  {
    key: 'AFRICASTALKING_API_KEY',
    group: "Africa's Talking SMS",
    requirement: 'Required',
    example: 'atsk_...',
    whereToGet: "Africa's Talking -> Settings -> API Key.",
    purpose: 'Authenticates SMS API requests.',
  },
  {
    key: 'AFRICASTALKING_SENDER_ID',
    group: "Africa's Talking SMS",
    requirement: 'Optional',
    example: 'ALNOOR',
    whereToGet: "Africa's Talking -> SMS -> Alphanumeric Sender ID.",
    purpose: 'Shows brand name on customer SMS.',
  },

  // Dev / Runtime
  {
    key: 'DISABLE_HMR',
    group: 'Dev / Runtime',
    requirement: 'Dev only',
    example: 'true',
    whereToGet: 'Set automatically in AI Studio.',
    purpose: 'Disables Vite HMR inside preview iframe.',
  },
];

export const WEBHOOK_ENDPOINTS: WebhookEndpointDoc[] = [
  {
    method: 'GET',
    path: '/api/health',
    auth: 'Public',
    purpose: 'Check DB, Cloudinary & WhatsApp status.',
  },
  {
    method: 'POST',
    path: '/api/mpesa/callback',
    auth: 'Safaricom callback',
    purpose: 'Receive M-Pesa STK Push payment confirmations.',
  },
  {
    method: 'POST',
    path: '/api/mpesa/c2b',
    auth: 'Safaricom C2B webhook',
    purpose: 'Receive manual Paybill payments.',
  },
  {
    method: 'GET',
    path: '/api/whatsapp/webhook',
    auth: 'WHATSAPP_VERIFY_TOKEN',
    purpose: 'Verify Meta webhook setup.',
  },
  {
    method: 'POST',
    path: '/api/whatsapp/webhook',
    auth: 'X-Hub-Signature-256 (META_APP_SECRET)',
    purpose: 'Receive WhatsApp admin messages & photos.',
  },
  {
    method: 'POST',
    path: '/api/internal/daily-summary/run',
    auth: 'Bearer <CRON_SECRET>',
    purpose: 'Run scheduled 8:00 PM EAT summary.',
  },
];

export const SETUP_CHAPTERS: SetupChapter[] = [
  {
    id: 'start-here',
    number: '01',
    title: 'Prepare Your Setup Screen',
    estimatedTime: '2 mins',
    goal: 'Check current status and open your Secrets panel.',
    steps: [
      {
        stepNumber: '1.1',
        title: 'Check what is already live',
        actions: [
          'Open https://YOUR-DOMAIN/api/health in a browser tab.',
          'Read the 3 flags: postgresConfigured, cloudinaryConfigured, whatsappLiveConfigured.',
        ],
        check: 'You see "ok": true and "postgresConfigured": true.',
      },
      {
        stepNumber: '1.2',
        title: 'Open your Secrets panel',
        actions: [
          'In AI Studio or Cloud Run, open Settings -> Secrets.',
          'Keep this tab open — every KEY=VALUE in Chapters 02–08 goes here.',
        ],
        check: 'You can add new secret keys and save them.',
      },
    ],
    commands: [
      {
        label: 'Check health flags via terminal',
        code: 'curl -sS https://YOUR-DOMAIN/api/health',
      },
    ],
  },
  {
    id: 'core-ai',
    number: '02',
    title: 'Set Domain, Production Mode & Gemini Key',
    estimatedTime: '8 mins',
    goal: 'Set your public HTTPS URL and enable AI parsing.',
    relatedGroup: 'Core & AI',
    steps: [
      {
        stepNumber: '2.1',
        title: 'Set your live domain URL',
        actions: [
          'Point your custom domain to your deployed app with HTTPS enabled.',
          'Copy the exact URL without a trailing slash (e.g. https://alnooratelier.co.ke).',
          'Add it to Secrets as APP_URL.',
        ],
        keysToSet: ['APP_URL'],
        check: 'Opening APP_URL in your browser loads the storefront with a padlock.',
      },
      {
        stepNumber: '2.2',
        title: 'Add your Gemini API key',
        actions: [
          'Go to aistudio.google.com.',
          'Click Get API key -> Create API key -> Copy.',
          'Save it in Secrets as GEMINI_API_KEY.',
        ],
        keysToSet: ['GEMINI_API_KEY'],
        check: 'GEMINI_API_KEY is saved on the server (never inside frontend code).',
      },
      {
        stepNumber: '2.3',
        title: 'Turn on production mode and build',
        actions: [
          'In Secrets / env vars, set NODE_ENV to production.',
          'Run npm run build.',
          'Start the app with npm start.',
        ],
        keysToSet: ['NODE_ENV'],
        check: 'dist/index.html and dist/server.mjs exist and the server runs cleanly.',
      },
    ],
    commands: [
      {
        label: 'Build and launch production server',
        code: 'npm run build && NODE_ENV=production npm start',
      },
    ],
  },
  {
    id: 'postgresql',
    number: '03',
    title: 'Confirm Cloud SQL PostgreSQL',
    estimatedTime: '4 mins',
    goal: 'Verify database keys and download your first backup.',
    relatedGroup: 'PostgreSQL (Cloud SQL)',
    steps: [
      {
        stepNumber: '3.1',
        title: 'Check the 4 runtime SQL keys',
        actions: [
          'Open Google Cloud -> Cloud SQL -> ai-studio-2bc50ab8 (region europe-west2).',
          'Confirm these 4 keys exist in Secrets: SQL_HOST, SQL_DB_NAME, SQL_USER, SQL_PASSWORD.',
          'Do NOT create a DATABASE_URL variable — this app uses SQL_* keys.',
        ],
        keysToSet: ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD'],
        check: 'GET /api/health shows "postgresConfigured": true.',
      },
      {
        stepNumber: '3.2',
        title: 'Keep migration keys separate',
        actions: [
          'Only when you change src/db/schema.ts, set SQL_ADMIN_USER and SQL_ADMIN_PASSWORD.',
          'Run the drizzle-kit push command below.',
        ],
        keysToSet: ['SQL_ADMIN_USER', 'SQL_ADMIN_PASSWORD'],
        check: 'All 14 tables remain intact in PostgreSQL.',
      },
    ],
    commands: [
      {
        label: 'Push schema updates (only after editing src/db/schema.ts)',
        code: 'npx drizzle-kit push --config=src/db/drizzle.config.ts',
      },
    ],
  },
  {
    id: 'auth-security',
    number: '04',
    title: 'Configure Google Sign-In & Owner Vault Lock',
    estimatedTime: '8 mins',
    goal: 'Allow your team to sign in and lock down /executive.',
    relatedGroup: 'Auth & Security',
    steps: [
      {
        stepNumber: '4.1',
        title: 'Add your domain to Firebase',
        actions: [
          'Go to console.firebase.google.com.',
          'Open project steam-courier-6k4jk.',
          'Click Authentication -> Settings -> Authorized domains -> Add domain.',
          'Paste your domain without https:// (e.g. alnooratelier.co.ke) and click Add.',
        ],
        check: 'Domain appears in the Firebase Authorized domains list.',
      },
      {
        stepNumber: '4.2',
        title: 'Assign owner Google emails',
        actions: [
          'In Secrets, add OWNER_EMAILS.',
          'Paste owner Gmail/Workspace emails separated by commas (e.g. David.Ndara@gmail.com).',
        ],
        keysToSet: ['OWNER_EMAILS'],
        check: 'Signing in at /admin with that email opens Owner Cockpit.',
      },
      {
        stepNumber: '4.3',
        title: 'Generate 2 random secrets',
        actions: [
          'Run openssl rand -hex 32 in a terminal twice.',
          'Save result #1 in Secrets as EXECUTIVE_SESSION_SECRET.',
          'Save result #2 in Secrets as CRON_SECRET.',
        ],
        keysToSet: ['EXECUTIVE_SESSION_SECRET', 'CRON_SECRET'],
        check: 'Both secrets are saved as different 64-character strings.',
      },
      {
        stepNumber: '4.4',
        title: 'Set the /executive vault password',
        actions: [
          'Create a strong 16+ character password in your password manager.',
          'Save it in Secrets as EXECUTIVE_ADMIN_PASSCODE.',
        ],
        keysToSet: ['EXECUTIVE_ADMIN_PASSCODE'],
        check: 'Opening /executive asks for this password immediately.',
      },
    ],
    commands: [
      {
        label: 'Generate 2 random secrets',
        code: 'openssl rand -hex 32\nopenssl rand -hex 32',
      },
    ],
  },
  {
    id: 'cloudinary',
    number: '05',
    title: 'Connect Cloudinary & Upload Real Curtain Photos',
    estimatedTime: '6 mins',
    goal: 'Replace sample images with real showroom and home photos.',
    relatedGroup: 'Cloudinary Media',
    steps: [
      {
        stepNumber: '5.1',
        title: 'Create free Cloudinary account',
        actions: [
          'Go to cloudinary.com and click Sign Up For Free.',
          'Verify your email and log into the Dashboard.',
        ],
        check: 'You can see Product Environment Credentials on the Dashboard.',
      },
      {
        stepNumber: '5.2',
        title: 'Copy your 3 Cloudinary keys',
        actions: [
          'Copy Cloud Name -> save in Secrets as CLOUDINARY_CLOUD_NAME.',
          'Go to Settings -> API Keys -> copy API Key -> save as CLOUDINARY_API_KEY.',
          'Click Reveal on API Secret -> copy -> save as CLOUDINARY_API_SECRET.',
          'Optional: add CLOUDINARY_FOLDER = al-noor-atelier.',
        ],
        keysToSet: [
          'CLOUDINARY_CLOUD_NAME',
          'CLOUDINARY_API_KEY',
          'CLOUDINARY_API_SECRET',
          'CLOUDINARY_FOLDER',
        ],
        check: 'Restart server -> GET /api/health shows "cloudinaryConfigured": true.',
      },
      {
        stepNumber: '5.3',
        title: 'Upload your first real photo',
        actions: [
          'Open /admin and sign in with your owner Google email.',
          'Click tab "WhatsApp Admin Bot" -> scroll to "Real Photos (Cloudinary)".',
          'Click Upload Photo under "Storefront Hero Photo" and pick a showroom photo (max 8 MB).',
        ],
        check: 'Open / (storefront) — your real photo appears in the Hero section.',
      },
    ],
  },
  {
    id: 'daraja',
    number: '06',
    title: 'Turn On Live Safaricom Daraja (M-Pesa)',
    estimatedTime: '15 mins (+ Safaricom approval)',
    goal: 'Collect real M-Pesa STK Push and Paybill payments.',
    relatedGroup: 'Safaricom Daraja (M-Pesa)',
    steps: [
      {
        stepNumber: '6.1',
        title: 'Test with Daraja Sandbox first',
        actions: [
          'Log in at developer.safaricom.co.ke -> My Apps -> Add a New App.',
          'Save DARAJA_ENV = sandbox in Secrets.',
          'Copy Consumer Key -> DARAJA_CONSUMER_KEY.',
          'Copy Consumer Secret -> DARAJA_CONSUMER_SECRET.',
          'Set DARAJA_SHORTCODE = 174379 and paste the sandbox passkey into DARAJA_PASSKEY.',
        ],
        keysToSet: [
          'DARAJA_ENV',
          'DARAJA_CONSUMER_KEY',
          'DARAJA_CONSUMER_SECRET',
          'DARAJA_SHORTCODE',
          'DARAJA_PASSKEY',
        ],
        check: 'Clicking Pay in the estimator sends a sandbox STK Push.',
      },
      {
        stepNumber: '6.2',
        title: 'Flip to Production after Safaricom Go-Live',
        actions: [
          'Complete Safaricom Go-Live approval for your Paybill/Till (e.g. 522533).',
          'Change DARAJA_ENV to production.',
          'Replace DARAJA_CONSUMER_KEY, DARAJA_CONSUMER_SECRET, DARAJA_SHORTCODE, and DARAJA_PASSKEY with your live values.',
          'Leave DARAJA_CALLBACK_URL blank (it uses ${APP_URL}/api/mpesa/callback automatically).',
        ],
        keysToSet: [
          'DARAJA_ENV',
          'DARAJA_CONSUMER_KEY',
          'DARAJA_CONSUMER_SECRET',
          'DARAJA_SHORTCODE',
          'DARAJA_PASSKEY',
          'DARAJA_CALLBACK_URL',
        ],
        check: 'A KES 1 live test payment completes and updates Owner Cockpit cashflow.',
      },
      {
        stepNumber: '6.3',
        title: 'Register C2B Paybill webhook',
        actions: [
          'In Safaricom C2B URL registration, paste:',
          'Confirmation URL: https://YOUR-DOMAIN/api/mpesa/c2b',
        ],
        check: 'Manual Paybill deposits match orders automatically.',
      },
    ],
  },
  {
    id: 'whatsapp-sms',
    number: '07',
    title: "Connect Meta WhatsApp & Africa's Talking SMS",
    estimatedTime: '15 mins',
    goal: 'Go live with WhatsApp bot replies, photo uploads, and SMS OTPs.',
    relatedGroup: 'Meta WhatsApp Cloud',
    steps: [
      {
        stepNumber: '7.1',
        title: 'Get your WhatsApp Phone Number ID & App Secret',
        actions: [
          'Open developers.facebook.com -> My Apps -> Create App -> Business.',
          'Add the WhatsApp product and link your Kenyan business number.',
          'Go to WhatsApp -> API Setup -> copy Phone number ID -> save as WHATSAPP_PHONE_NUMBER_ID.',
          'Go to App Settings -> Basic -> copy App Secret -> save as META_APP_SECRET.',
        ],
        keysToSet: ['WHATSAPP_PHONE_NUMBER_ID', 'META_APP_SECRET'],
        check: 'Both values are saved in Secrets.',
      },
      {
        stepNumber: '7.2',
        title: 'Create a permanent WhatsApp access token',
        actions: [
          'Open business.facebook.com/settings -> Users -> System Users -> Add.',
          'Assign your WhatsApp app to that System User.',
          'Click Generate Token -> select whatsapp_business_messaging -> Expiration: Never.',
          'Copy the token -> save in Secrets as WHATSAPP_ACCESS_TOKEN.',
        ],
        keysToSet: ['WHATSAPP_ACCESS_TOKEN'],
        check: 'Restart server -> GET /api/health shows "whatsappLiveConfigured": true.',
      },
      {
        stepNumber: '7.3',
        title: 'Verify the Meta Webhook URL',
        actions: [
          'Invent a random 24+ character password -> save in Secrets as WHATSAPP_VERIFY_TOKEN.',
          'In Meta App -> WhatsApp -> Configuration -> Webhook -> Edit.',
          'Callback URL: https://YOUR-DOMAIN/api/whatsapp/webhook',
          'Verify token: paste the EXACT same WHATSAPP_VERIFY_TOKEN.',
          'Click Verify and Save -> toggle ON subscribe for "messages".',
        ],
        keysToSet: ['WHATSAPP_VERIFY_TOKEN'],
        check: 'Send "pulse" from your owner WhatsApp SIM -> receive live reply.',
      },
      {
        stepNumber: '7.4',
        title: "Connect Africa's Talking SMS",
        actions: [
          'Log in at account.africastalking.com -> Create live app & top up SMS credits.',
          'Copy Username -> save as AFRICASTALKING_USERNAME.',
          'Go to Settings -> API Key -> copy -> save as AFRICASTALKING_API_KEY.',
          'Optional: save your approved Sender ID (e.g. ALNOOR) as AFRICASTALKING_SENDER_ID.',
        ],
        keysToSet: [
          'AFRICASTALKING_USERNAME',
          'AFRICASTALKING_API_KEY',
          'AFRICASTALKING_SENDER_ID',
        ],
        check: 'Requesting a B2B dealer OTP delivers a live SMS.',
      },
    ],
  },
  {
    id: 'ops-scheduler',
    number: '08',
    title: 'Schedule the 8:00 PM Daily Briefing',
    estimatedTime: '5 mins',
    goal: 'Send the owner WhatsApp summary every night at 8:00 PM EAT.',
    steps: [
      {
        stepNumber: '8.1',
        title: 'Create the Cloud Scheduler job',
        actions: [
          'Open Google Cloud Console -> Cloud Scheduler -> Create Job.',
          'Name: alnoor-daily-briefing',
          'Frequency: 0 20 * * *',
          'Timezone: Africa/Nairobi',
        ],
        check: 'Next run time reads 20:00 EAT.',
      },
      {
        stepNumber: '8.2',
        title: 'Add target URL and secret header',
        actions: [
          'Execution type: HTTP, Method: POST.',
          'URL: https://YOUR-DOMAIN/api/internal/daily-summary/run',
          'Add Header: Name = Authorization, Value = Bearer YOUR_CRON_SECRET',
          'Click Create -> then click Force run to test.',
        ],
        check: 'Force run succeeds (HTTP 200/201) and owner receives the WhatsApp digest.',
      },
    ],
    commands: [
      {
        label: 'Test the scheduled briefing from terminal',
        code: 'curl -i -X POST https://YOUR-DOMAIN/api/internal/daily-summary/run \\\n  -H "Authorization: Bearer YOUR_CRON_SECRET"',
      },
    ],
  },
  {
    id: 'verification',
    number: '09',
    title: 'Final Go-Live Check (5 Minutes)',
    estimatedTime: '5 mins',
    goal: 'Confirm everything is green before announcing launch.',
    steps: [
      {
        stepNumber: '9.1',
        title: 'Run tests, type-check, and build',
        actions: ['Run the command below locally or in CI.'],
        check: 'All 268 tests pass and build completes with zero errors.',
      },
      {
        stepNumber: '9.2',
        title: 'Check all 3 flags on /api/health',
        actions: ['Open https://YOUR-DOMAIN/api/health in your browser.'],
        check: 'postgresConfigured, cloudinaryConfigured, and whatsappLiveConfigured are ALL true.',
      },
      {
        stepNumber: '9.3',
        title: 'Confirm internal routes block outsiders',
        actions: ['Run the curl command below without any login token.'],
        check: 'Response status is HTTP 401 Unauthorized.',
      },
      {
        stepNumber: '9.4',
        title: 'Save your first JSON backup & check /terms',
        actions: [
          'Open /admin -> click "Backup JSON" -> save file to Google Drive.',
          'Open /terms and confirm your Paybill number and phone number are right.',
        ],
        check: 'Backup downloaded and /terms matches your live business details.',
      },
    ],
    commands: [
      {
        label: '9.1 — Full test & build check',
        code: 'npm test && npm run lint && npm run build',
      },
      {
        label: '9.3 — Verify auth block (expect 401)',
        code: 'curl -i https://YOUR-DOMAIN/api/admin/overview',
      },
    ],
  },
];

export function buildEnvTemplateText(): string {
  const lines: string[] = [
    '# Al-Noor Atelier & Trade Engine — Complete Production .env Template',
    '# Paste needed keys into Settings -> Secrets or your hosting Secret Manager.',
    '# Never commit real secret values to Git.',
    '',
  ];
  for (const group of ENV_VAR_GROUPS) {
    lines.push(`# === ${group} ===`);
    const groupVars = ALL_ENV_VARS.filter((v) => v.group === group);
    for (const v of groupVars) {
      lines.push(`# [${v.requirement}] ${v.whereToGet}`);
      lines.push(`${v.key}=`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
