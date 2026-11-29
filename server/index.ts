import 'dotenv/config'
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import cors from 'cors'
import express, { type Request, type Response, type NextFunction } from 'express'

type Intent = 'REPORT_SYMPTOM' | 'ASK_MEDICINE' | 'CONFIRM_DOSE_TAKEN' | 'SNOOZE' | 'FEEL_WORSE' | 'EMERGENCY'
type NotificationStatus = 'sent' | 'demo' | 'failed'
type Medicine = { name: string; dosage: string; timing: string; maxPerDay: number; minGapHours: number; durationDays: number; notes: string }
type CarePlan = { illness: string; medicines: Medicine[]; allergies: string[]; neverTake: string[]; parentMessage: string }

const isProduction = process.env.NODE_ENV === 'production'
const encryptionSecret = process.env.DATA_ENCRYPTION_KEY
if (isProduction && (!encryptionSecret || encryptionSecret === 'replace-with-a-long-random-secret')) {
  throw new Error('Set a unique DATA_ENCRYPTION_KEY before starting in production.')
}
const encryptionKey = createHash('sha256').update(encryptionSecret || 'motherscare-local-demo-key-change-before-use').digest()
const defaultDatabasePath = process.env.VERCEL === '1' ? '/tmp/motherscare.sqlite' : './data/motherscare.sqlite'
const dbPath = resolve(process.env.DATABASE_PATH || defaultDatabasePath)
mkdirSync(dirname(dbPath), { recursive: true })
const db = new DatabaseSync(dbPath)
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, phone TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS parent_child_links (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES users(id), child_id TEXT NOT NULL REFERENCES users(id), invite_code TEXT NOT NULL, consented_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS care_plans (id TEXT PRIMARY KEY, child_id TEXT NOT NULL REFERENCES users(id), illness TEXT NOT NULL, plan_encrypted TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS medicines (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES care_plans(id) ON DELETE CASCADE, medicine_encrypted TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS dose_schedules (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES care_plans(id) ON DELETE CASCADE, schedule_encrypted TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS dose_logs (id TEXT PRIMARY KEY, child_id TEXT NOT NULL REFERENCES users(id), plan_id TEXT NOT NULL REFERENCES care_plans(id), details_encrypted TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS symptom_reports (id TEXT PRIMARY KEY, child_id TEXT NOT NULL REFERENCES users(id), details_encrypted TEXT NOT NULL, urgent INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES users(id), event_type TEXT NOT NULL, message_encrypted TEXT NOT NULL, delivery_status TEXT NOT NULL, error_code TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS missed_dose_alerts (dose_log_id TEXT PRIMARY KEY REFERENCES dose_logs(id), created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), message_encrypted TEXT NOT NULL, remind_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS voice_settings (user_id TEXT PRIMARY KEY REFERENCES users(id), engine TEXT NOT NULL DEFAULT 'browser', language TEXT NOT NULL DEFAULT 'en-IN', captions INTEGER NOT NULL DEFAULT 1, reduce_motion INTEGER NOT NULL DEFAULT 0);
`)

function seal(value: unknown): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${body.toString('base64')}`
}

function unseal<T>(value: string): T {
  const [iv, tag, body] = value.split('.')
  if (!iv || !tag || !body) throw new Error('Encrypted care data is malformed.')
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(iv, 'base64'))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8')) as T
}

const demoParentId = 'demo-mom'
const demoChildId = 'demo-aarav'
const demoPlanId = 'demo-fever'
const starterPlan: CarePlan = {
  illness: 'Fever',
  medicines: [{
    name: 'Paracetamol',
    dosage: '500 mg',
    timing: 'Every 6 hours, after food',
    maxPerDay: 4,
    minGapHours: 6,
    durationDays: 3,
    notes: 'Take after food. Do not take on an empty stomach.',
  }],
  allergies: [],
  neverTake: [],
  parentMessage: 'Beta, I am right here. Sip some water and get some rest. Call me if you need me.',
}

function mirrorEncryptedPlan(planId: string, plan: CarePlan) {
  db.prepare('DELETE FROM medicines WHERE plan_id = ?').run(planId)
  db.prepare('DELETE FROM dose_schedules WHERE plan_id = ?').run(planId)
  const medicineInsert = db.prepare('INSERT INTO medicines (id, plan_id, medicine_encrypted) VALUES (?, ?, ?)')
  const scheduleInsert = db.prepare('INSERT INTO dose_schedules (id, plan_id, schedule_encrypted) VALUES (?, ?, ?)')
  for (const medicine of plan.medicines) {
    medicineInsert.run(randomUUID(), planId, seal(medicine))
    scheduleInsert.run(randomUUID(), planId, seal({
      timing: medicine.timing,
      maxPerDay: medicine.maxPerDay,
      minGapHours: medicine.minGapHours,
      durationDays: medicine.durationDays,
      notes: medicine.notes,
    }))
  }
}

function seedDemo() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }
  if (count.count > 0) return
  const addUser = db.prepare('INSERT INTO users (id, name, role, phone) VALUES (?, ?, ?, ?)')
  addUser.run(demoParentId, 'Meera Sharma', 'parent', '+91 98765 43210')
  addUser.run(demoChildId, 'Aarav Sharma', 'child', '+91 98765 12345')
  db.prepare('INSERT INTO parent_child_links (id, parent_id, child_id, invite_code, consented_at) VALUES (?, ?, ?, ?, ?)')
    .run(randomUUID(), demoParentId, demoChildId, 'CARE-4829', new Date().toISOString())
  db.prepare('INSERT INTO care_plans (id, child_id, illness, plan_encrypted, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(demoPlanId, demoChildId, starterPlan.illness, seal(starterPlan), new Date().toISOString())
  mirrorEncryptedPlan(demoPlanId, starterPlan)
  db.prepare('INSERT OR IGNORE INTO voice_settings (user_id) VALUES (?)').run(demoChildId)
  db.prepare('INSERT OR IGNORE INTO voice_settings (user_id) VALUES (?)').run(demoParentId)
}
seedDemo()

const app = express()
app.disable('x-powered-by')
app.use(cors({ origin: process.env.APP_ORIGIN || 'http://localhost:5173' }))
app.use(express.json({ limit: '32kb' }))

function getPlan(childId = demoChildId): (CarePlan & { id: string }) | null {
  const row = db.prepare('SELECT id, plan_encrypted FROM care_plans WHERE child_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(childId) as { id: string; plan_encrypted: string } | undefined
  return row ? { id: row.id, ...unseal<CarePlan>(row.plan_encrypted) } : null
}

function safeUser(row: Record<string, unknown> | undefined) {
  if (!row) return null
  return { id: row.id, name: row.name, role: row.role, phone: row.phone }
}

type NotificationInput = { parentId: string; parentPhone?: string; eventType: string; message: string }
class NotificationService {
  async send({ parentId, parentPhone, eventType, message }: NotificationInput): Promise<{ status: NotificationStatus; error?: string }> {
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
    const token = process.env.WHATSAPP_ACCESS_TOKEN
    const recipient = process.env.WHATSAPP_RECIPIENT_PHONE || parentPhone
    let status: NotificationStatus = 'demo'
    let error: string | undefined
    if (phoneNumberId && token && recipient) {
      const version = process.env.WHATSAPP_GRAPH_VERSION || 'v21.0'
      try {
        const response = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: recipient.replace(/[^\d+]/g, ''),
            type: 'text',
            text: { body: message },
          }),
        })
        if (response.ok) {
          status = 'sent'
        } else {
          status = 'failed'
          error = `WhatsApp API returned HTTP ${response.status}`
        }
      } catch (reason) {
        status = 'failed'
        error = reason instanceof Error ? `WhatsApp delivery failed: ${reason.message}` : 'WhatsApp delivery failed.'
      }
    }
    if (error) console.error(error)
    db.prepare(`INSERT INTO notifications (id, parent_id, event_type, message_encrypted, delivery_status, error_code, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), parentId, eventType, seal(message), status, error || null, new Date().toISOString())
    return { status, error }
  }
}
const notificationService = new NotificationService()

async function notifyParent(eventType: string, message: string) {
  const parent = db.prepare(`SELECT u.id, u.phone FROM users u JOIN parent_child_links l ON l.parent_id = u.id WHERE l.child_id = ? LIMIT 1`)
    .get(demoChildId) as { id: string; phone: string } | undefined
  if (!parent) return { status: 'failed' as const, error: 'No linked parent is available.' }
  return notificationService.send({ parentId: parent.id, parentPhone: parent.phone, eventType, message })
}

function classifyLocally(text: string): Intent {
  const value = text.toLowerCase().normalize('NFKD')
  if (/\b(10[3-9]|1[1-9]\d)\s?(?:°\s?)?(?:f|degrees?)?\b|\b39\.[4-9]\s?(?:°\s?)?c\b|difficulty breathing|can't breathe|cannot breathe|chest pain|faint(ed|ing)?|blood in|vomit(ing)? blood|severe vomiting|lasting symptoms|persistent symptoms|symptoms? (?:for|lasting) (?:more than )?\d+ days|been (?:sick|unwell|feverish) (?:for )?(?:more than )?\d+ days|not gone away for|saans nahi|saans lene|behosh|seene mein dard|khoon|bahut tez bukhar/.test(value)) return 'EMERGENCY'
  if (/\b(worse|getting worse|feel worse|badha|zyada kharab|tabiyat kharab|dard badh|not improving)\b/.test(value)) return 'FEEL_WORSE'
  if (/\b(took|taken|had my|dose done|tablet le|dawa le li|kha li|medicine taken|pill taken)\b/.test(value)) return 'CONFIRM_DOSE_TAKEN'
  if (/\b(later|remind|snooze|baad mein|thodi der|yaad dilana)\b/.test(value)) return 'SNOOZE'
  if (/\b(what medicine|which medicine|medicine should|what should i take|dawa|kaunsi dawa|kya loon|medicine for)\b/.test(value)) return 'ASK_MEDICINE'
  return 'REPORT_SYMPTOM'
}

async function classifyIntent(text: string): Promise<Intent> {
  const apiKey = process.env.LLM_API_KEY
  const apiUrl = process.env.LLM_API_URL
  if (!apiKey || !apiUrl) return classifyLocally(text)
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.LLM_MODEL || 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `Classify the message into exactly one intent: REPORT_SYMPTOM, ASK_MEDICINE, CONFIRM_DOSE_TAKEN, SNOOZE, FEEL_WORSE, EMERGENCY. Detect urgent red flags literally (difficulty breathing, chest pain, fainting, blood, severe vomiting, fever at least 103 F). Reply only as JSON {"intent":"..."}; never give medical advice, medicine, or dosage.` },
        { role: 'user', content: text },
      ],
    }),
  })
  if (!response.ok) throw new Error(`Intent service returned HTTP ${response.status}.`)
  const result = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
  const content = result.choices?.[0]?.message?.content
  if (!content) throw new Error('Intent service returned an empty result.')
  const parsed = JSON.parse(content) as { intent?: string }
  const allowed: Intent[] = ['REPORT_SYMPTOM', 'ASK_MEDICINE', 'CONFIRM_DOSE_TAKEN', 'SNOOZE', 'FEEL_WORSE', 'EMERGENCY']
  if (!parsed.intent || !allowed.includes(parsed.intent as Intent)) throw new Error('Intent service returned an unsupported intent.')
  const intent = parsed.intent as Intent
  return classifyLocally(text) === 'EMERGENCY' ? 'EMERGENCY' : intent
}

function redFlag(text: string): boolean {
  return classifyLocally(text) === 'EMERGENCY'
}

function matchesBlockedMedicine(medicineName: string, names: string[]): boolean {
  const medicine = medicineName.trim().toLowerCase()
  return names.some((entry) => {
    const blocked = entry.trim().toLowerCase()
    return blocked === medicine || blocked.startsWith(`${medicine} `) || medicine.startsWith(`${blocked} `)
  })
}

function validPlan(value: unknown): value is CarePlan {
  if (!value || typeof value !== 'object') return false
  const plan = value as Partial<CarePlan>
  return typeof plan.illness === 'string'
    && Array.isArray(plan.medicines)
    && plan.medicines.length > 0
    && plan.medicines.every((medicine) => typeof medicine.name === 'string' && medicine.name.trim()
      && typeof medicine.dosage === 'string' && typeof medicine.timing === 'string'
      && Number.isInteger(medicine.maxPerDay) && medicine.maxPerDay > 0
      && Number.isFinite(medicine.minGapHours) && medicine.minGapHours > 0
      && Number.isInteger(medicine.durationDays) && medicine.durationDays > 0
      && typeof medicine.notes === 'string')
    && Array.isArray(plan.allergies) && plan.allergies.every((entry) => typeof entry === 'string')
    && Array.isArray(plan.neverTake) && plan.neverTake.every((entry) => typeof entry === 'string')
    && typeof plan.parentMessage === 'string' && plan.parentMessage.length <= 2000
}

app.get('/api/health', (_req, res) => res.json({ ok: true }))

app.get('/api/bootstrap', (_req, res) => {
  const parent = safeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(demoParentId) as Record<string, unknown> | undefined)
  const child = safeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(demoChildId) as Record<string, unknown> | undefined)
  const link = db.prepare('SELECT invite_code, consented_at FROM parent_child_links WHERE child_id = ?')
    .get(demoChildId) as { invite_code: string; consented_at: string } | undefined
  const plan = getPlan()
  const rawDoseLogs = db.prepare('SELECT details_encrypted, created_at FROM dose_logs WHERE child_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(demoChildId) as Array<{ details_encrypted: string; created_at: string }>
  const rawSymptoms = db.prepare('SELECT details_encrypted, urgent, created_at FROM symptom_reports WHERE child_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(demoChildId) as Array<{ details_encrypted: string; urgent: number; created_at: string }>
  const rawNotifications = db.prepare('SELECT event_type, message_encrypted, delivery_status, error_code, created_at FROM notifications WHERE parent_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(demoParentId) as Array<{ event_type: string; message_encrypted: string; delivery_status: NotificationStatus; error_code: string | null; created_at: string }>
  const voice = db.prepare('SELECT engine, language, captions, reduce_motion FROM voice_settings WHERE user_id = ?')
    .get(demoChildId) as { engine: string; language: string; captions: number; reduce_motion: number }
  res.json({
    parent, child, link,
    carePlan: plan,
    doseLogs: rawDoseLogs.map((row) => ({ ...unseal<{ medicine: string; dosage: string }>(row.details_encrypted), createdAt: row.created_at })),
    symptomReports: rawSymptoms.map((row) => ({ ...unseal<{ text: string; intent: Intent }>(row.details_encrypted), urgent: Boolean(row.urgent), createdAt: row.created_at })),
    notifications: rawNotifications.map((row) => ({
      eventType: row.event_type,
      message: unseal<string>(row.message_encrypted),
      status: row.delivery_status,
      error: row.error_code,
      createdAt: row.created_at,
    })),
    voiceSettings: { engine: voice.engine, language: voice.language, captions: Boolean(voice.captions), reduceMotion: Boolean(voice.reduce_motion) },
  })
})

app.put('/api/care-plan', (req, res) => {
  const plan = req.body as CarePlan
  if (!validPlan(plan)) return res.status(400).json({ error: 'Add a medicine name, dosage, timing, dose limits, and duration before saving.' })
  const planId = db.prepare('SELECT id FROM care_plans WHERE child_id = ? ORDER BY updated_at DESC LIMIT 1').get(demoChildId) as { id: string } | undefined
  const id = planId?.id || randomUUID()
  const updatedAt = new Date().toISOString()
  db.prepare(`INSERT INTO care_plans (id, child_id, illness, plan_encrypted, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET illness = excluded.illness, plan_encrypted = excluded.plan_encrypted, updated_at = excluded.updated_at`)
    .run(id, demoChildId, plan.illness.trim(), seal(plan), updatedAt)
  mirrorEncryptedPlan(id, plan)
  res.json({ carePlan: { id, ...plan }, updatedAt })
})

app.post('/api/intent', async (req, res, next) => {
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
    if (!text || text.length > 1000) return res.status(400).json({ error: 'Please enter a message under 1,000 characters.' })
    res.json({ intent: await classifyIntent(text), urgent: redFlag(text) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/symptoms', async (req, res, next) => {
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
    if (!text || text.length > 1000) return res.status(400).json({ error: 'Please share a symptom under 1,000 characters.' })
    const intent = await classifyIntent(text)
    const urgent = intent === 'EMERGENCY' || intent === 'FEEL_WORSE'
    db.prepare('INSERT INTO symptom_reports (id, child_id, details_encrypted, urgent, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), demoChildId, seal({ text, intent }), Number(urgent), new Date().toISOString())
    const message = urgent
      ? `🚨 Urgent: Aarav says "${text}". Please call him now and contact a doctor or local emergency services if needed.`
      : `Aarav is feeling unwell: "${text}". Please check in when you can.`
    const eventType = intent === 'EMERGENCY' ? 'emergency' : intent === 'FEEL_WORSE' ? 'feeling_worse' : 'symptom'
    const delivery = await notifyParent(eventType, message)
    res.status(201).json({ intent, urgent, notification: delivery })
  } catch (error) {
    next(error)
  }
})

app.post('/api/alerts/no-plan', async (req, res, next) => {
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
    if (!text || text.length > 1000) return res.status(400).json({ error: 'Please enter a message under 1,000 characters.' })
    const message = `Aarav asked for care guidance about "${text}", but there is no saved plan for it. Please check in with him.`
    res.status(201).json({ notification: await notifyParent('no_care_plan', message) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/doses/confirm', async (req, res, next) => {
  try {
    const plan = getPlan()
    if (!plan) return res.status(404).json({ error: 'Mom has not added a care plan yet.' })
    const medicine = plan.medicines[0]
    const now = Date.now()
    const allLogs = db.prepare('SELECT id, details_encrypted, created_at FROM dose_logs WHERE plan_id = ? ORDER BY created_at DESC')
      .all(plan.id) as Array<{ id: string; details_encrypted: string; created_at: string }>
    const logs = allLogs.filter((log) => unseal<{ medicine: string }>(log.details_encrypted).medicine.toLowerCase() === medicine.name.toLowerCase())
    const lastDose = logs[0] ? new Date(logs[0].created_at).getTime() : 0
    const elapsedHours = (now - lastDose) / 3_600_000
    if (lastDose && elapsedHours < medicine.minGapHours) {
      const remainingMinutes = Math.ceil((medicine.minGapHours - elapsedHours) * 60)
      return res.status(409).json({ error: `It is too soon for another dose. Mom's plan says to wait ${medicine.minGapHours} hours between doses; about ${remainingMinutes} minutes remain.` })
    }
    const since24Hours = now - 86_400_000
    const dosesIn24Hours = logs.filter((log) => new Date(log.created_at).getTime() > since24Hours).length
    if (dosesIn24Hours >= medicine.maxPerDay) {
      return res.status(409).json({ error: `Mom's plan allows at most ${medicine.maxPerDay} doses in 24 hours. I won't log another dose.` })
    }
    const firstDose = logs[logs.length - 1] ? new Date(logs[logs.length - 1].created_at).getTime() : 0
    if (firstDose && now - firstDose >= medicine.durationDays * 86_400_000) {
      return res.status(409).json({ error: `The ${medicine.durationDays}-day plan has ended. Please check with Mom or a doctor before taking more.` })
    }
    if (matchesBlockedMedicine(medicine.name, [...plan.allergies, ...plan.neverTake])) {
      return res.status(409).json({ error: 'This medicine matches the allergy or never-take list. I will not read it out or log it; please contact Mom or a doctor.' })
    }
    const createdAt = new Date().toISOString()
    db.prepare('INSERT INTO dose_logs (id, child_id, plan_id, details_encrypted, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), demoChildId, plan.id, seal({ medicine: medicine.name, dosage: medicine.dosage }), createdAt)
    const nextDue = new Date(now + medicine.minGapHours * 3_600_000).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    const message = `✅ Aarav took ${medicine.name} ${medicine.dosage} at ${new Date(now).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}. Next dose due after ${medicine.minGapHours} hours (around ${nextDue}).`
    const notification = await notifyParent('dose_taken', message)
    res.status(201).json({ medicine: medicine.name, dosage: medicine.dosage, createdAt, nextDue, notification })
  } catch (error) {
    next(error)
  }
})

app.post('/api/doses/snooze', (_req, res) => {
  const remindAt = new Date(Date.now() + 30 * 60_000).toISOString()
  const message = 'A little reminder from Mom: when you feel ready, check in on your saved care plan.'
  db.prepare('INSERT INTO reminders (id, user_id, message_encrypted, remind_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), demoChildId, seal(message), remindAt, 'pending', new Date().toISOString())
  res.json({ message: 'Okay, I’ll remind you in 30 minutes.', remindAt })
})

app.get('/api/reminders/pending', (_req, res) => {
  const due = db.prepare(`SELECT id, message_encrypted FROM reminders WHERE user_id = ? AND status = 'pending' AND remind_at <= ? ORDER BY remind_at`)
    .all(demoChildId, new Date().toISOString()) as Array<{ id: string; message_encrypted: string }>
  const markDelivered = db.prepare("UPDATE reminders SET status = 'delivered' WHERE id = ?")
  for (const reminder of due) markDelivered.run(reminder.id)
  res.json({ reminders: due.map((reminder) => ({ message: unseal<string>(reminder.message_encrypted) })) })
})

app.put('/api/voice-settings', (req, res) => {
  const { engine, language, captions, reduceMotion } = req.body ?? {}
  if (!['browser', 'wispr'].includes(engine) || !['en-IN', 'hi-IN', 'en'].includes(language)) {
    return res.status(400).json({ error: 'Choose a supported voice engine and language.' })
  }
  db.prepare(`INSERT INTO voice_settings (user_id, engine, language, captions, reduce_motion) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET engine = excluded.engine, language = excluded.language, captions = excluded.captions, reduce_motion = excluded.reduce_motion`)
    .run(demoChildId, engine, language, Number(Boolean(captions)), Number(Boolean(reduceMotion)))
  res.json({ engine, language, captions: Boolean(captions), reduceMotion: Boolean(reduceMotion) })
})

app.delete('/api/data', (_req, res) => {
  db.exec('DELETE FROM notifications; DELETE FROM missed_dose_alerts; DELETE FROM reminders; DELETE FROM symptom_reports; DELETE FROM dose_logs; DELETE FROM dose_schedules; DELETE FROM medicines; DELETE FROM care_plans; DELETE FROM parent_child_links; DELETE FROM voice_settings; DELETE FROM users;')
  res.json({ ok: true, message: 'Demo data deleted. Restart the server to reseed the demo account.' })
})

async function checkMissedDose() {
  const plan = getPlan()
  if (!plan) return
  const allLogs = db.prepare('SELECT id, details_encrypted, created_at FROM dose_logs WHERE plan_id = ? ORDER BY created_at DESC')
    .all(plan.id) as Array<{ id: string; details_encrypted: string; created_at: string }>
  for (const medicine of plan.medicines) {
    const lastLog = allLogs.find((log) => unseal<{ medicine: string }>(log.details_encrypted).medicine.toLowerCase() === medicine.name.toLowerCase())
    if (!lastLog) continue
    const dueAt = new Date(new Date(lastLog.created_at).getTime() + medicine.minGapHours * 3_600_000)
    if (Date.now() < dueAt.getTime() + 30 * 60_000) continue
    const alreadyAlerted = db.prepare('SELECT 1 FROM missed_dose_alerts WHERE dose_log_id = ?').get(lastLog.id)
    if (alreadyAlerted) continue
    db.prepare('INSERT INTO missed_dose_alerts (dose_log_id, created_at) VALUES (?, ?)').run(lastLog.id, new Date().toISOString())
    await notifyParent('dose_missed', `⏰ Aarav's ${medicine.name} dose was due around ${dueAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}, but no confirmation came through. Please check in with him.`)
  }
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : 'Unexpected server error.'
  console.error(message)
  res.status(502).json({ error: message })
})

export default app

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const port = Number(process.env.PORT || 8787)
  app.listen(port, () => {
    console.log(`MothersCare API listening on http://localhost:${port}`)
    const reminderInterval = setInterval(() => { void checkMissedDose().catch((error: unknown) => console.error(error)) }, 60_000)
    reminderInterval.unref()
  })
}
