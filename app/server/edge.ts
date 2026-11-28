import { createApi, type CronContext } from './api';
import { supabaseAuth } from './auth';
import { decryptSecret, secretContext } from './core/secrets';
import { bankJob, deliveryJob } from './cron';
import { licenseDigestMailer } from './digest';
import { checkBrevoKey, createBrevoMessenger } from './providers';
import { createRestStore } from './store/rest';

/**
 * Sestavení serveru platformy z proměnných prostředí Supabase Edge Function (viz docs/DEPLOY.md).
 *
 * Automaticky dostupné v Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
 * Vlastní tajné hodnoty (Edge Functions → Secrets):
 *   PLATFORM_ADMIN_EMAILS  e-maily vlastníků platformy (správa provozoven a licencí), oddělené čárkou
 *   SECRETS_KEY            klíč pro šifrování tajných údajů provozoven (aspoň 32 znaků)
 *   CRON_SECRET            tajemství pro /api/cron (volá ho plánovač v databázi)
 *   ALLOWED_ORIGINS        adresy aplikace a vlastní domény provozoven, oddělené čárkou (počítá se jen původ:
 *                          https://michalcipro.github.io i pro aplikaci v podadresáři)
 *   PUBLIC_API_URL         veřejná adresa API (odkazy pro odhlášení z novinek)
 *   PUBLIC_APP_URL         adresa aplikace i s podadresářem, např. https://…github.io/rezerva-n--system/app
 *                          (odkaz na konzoli v denním přehledu licencí, adresa provozovny v pozvánce majitele)
 *   UNSUBSCRIBE_SECRET     podpis odkazů pro odhlášení (jinak se použije CRON_SECRET)
 *   BREVO_API_KEY, MAIL_FROM, MAIL_FROM_NAME   odesílání e-mailů
 *   PLATFORM_NAME          název platformy v pozvánce majitele nové provozovny (nepovinné)
 *   SUPPORT_EMAIL          kontakt na podporu v pozvánce, odpovědi na pozvánku jdou sem (nepovinné)
 *   SMS_SENDER             nepoužívá se – platforma SMS neposílá (SMS_ENABLED v src/engine/channels.ts);
 *                          zůstává jen pro případné pozdější zapnutí SMS
 *   APP_ANON_KEY, APP_SERVICE_KEY  nové klíče Supabase (sb_publishable_…, sb_secret_…), pokud se nepoužívají starší
 *   CLINIC_ID              provozovna pro adresu bez /<slug> (jinak jen když je na platformě jediná)
 *   FIO_TOKEN              jen pro instalaci s jedinou provozovnou – jinak se token zadává v konzoli platformy
 */

export type Env = Record<string, string | undefined>;

function misconfigured(message: string): (req: Request) => Promise<Response> {
  return async () =>
    new Response(JSON.stringify({ error: 'Server není nastavený.', code: 'server_error', detail: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
}

const list = (v: string | undefined): string[] =>
  (v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Původ (schéma, doména, port) – hlavička Origin cestu nemá, např. https://…github.io/rezerva-n--system/app → https://…github.io. */
function originOf(v: string): string {
  try {
    return new URL(v).origin;
  } catch {
    return v.replace(/\/$/, '');
  }
}

export function createEdgeHandler(env: Env): (req: Request) => Promise<Response> {
  const url = env.SUPABASE_URL;
  const anonKey = env.APP_ANON_KEY || env.SUPABASE_ANON_KEY;
  const serviceKey = env.APP_SERVICE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceKey) return misconfigured('Chybí SUPABASE_URL nebo klíče projektu.');

  const log = (message: string, detail?: Record<string, unknown>): void => console.log(JSON.stringify({ message, ...detail }));
  const store = createRestStore({ url, serviceKey });
  const auth = supabaseAuth({ url, anonKey, serviceKey, store });
  const unsubscribeSecret = env.UNSUBSCRIBE_SECRET || env.CRON_SECRET;
  const secretsKey = env.SECRETS_KEY || undefined;
  const cronJobs = [];
  // smsSender (SMS_SENDER) se nepoužívá, dokud jsou SMS vypnuté – automatika SMS neodesílá
  const messenger =
    env.BREVO_API_KEY && env.MAIL_FROM
      ? createBrevoMessenger({ apiKey: env.BREVO_API_KEY, senderEmail: env.MAIL_FROM, senderName: env.MAIL_FROM_NAME ?? '', smsSender: env.SMS_SENDER ?? '' })
      : null;
  if (messenger) cronJobs.push(deliveryJob({ messenger, publicApiUrl: env.PUBLIC_API_URL, unsubscribeSecret, log }));
  const admins = list(env.PLATFORM_ADMIN_EMAILS);
  const licenseDigest = messenger && admins.length ? licenseDigestMailer(messenger, admins, env.PUBLIC_APP_URL) : undefined;
  // párování plateb: každá provozovna má vlastní účet a token (šifrovaně v databázi)
  const tokenFor = async ({ clinicId }: CronContext): Promise<string | null> => {
    const secrets = await store.getClinicSecrets(clinicId);
    if (secrets.fio_token && secretsKey) {
      try {
        return await decryptSecret(secretsKey, secrets.fio_token, secretContext(clinicId, 'fio_token'));
      } catch {
        log('Token Fio provozovny nejde rozšifrovat (změněný SECRETS_KEY?)', { clinicId });
        return null;
      }
    }
    if (env.FIO_TOKEN && (await store.listClinics()).length === 1) return env.FIO_TOKEN;
    return null;
  };
  cronJobs.push(bankJob({ tokenFor, log }));

  return createApi({
    store,
    auth,
    cronSecret: env.CRON_SECRET,
    allowedOrigins: list(env.ALLOWED_ORIGINS).map(originOf),
    defaultClinicId: env.CLINIC_ID || undefined,
    platformAdmins: admins,
    secretsKey,
    unsubscribeSecret,
    cronJobs,
    licenseDigest,
    // pozvánka majitele při založení provozovny (bez Brevo nebo PUBLIC_APP_URL se neposílá)
    messenger: messenger ?? undefined,
    // denní kontrola klíče (a varování ve správě platformy, když přestane platit)
    mailCheck: messenger && env.BREVO_API_KEY ? () => checkBrevoKey({ apiKey: env.BREVO_API_KEY ?? '' }) : undefined,
    publicAppUrl: env.PUBLIC_APP_URL || undefined,
    supportEmail: env.SUPPORT_EMAIL || undefined,
    platformName: env.PLATFORM_NAME || undefined,
    log,
  });
}
