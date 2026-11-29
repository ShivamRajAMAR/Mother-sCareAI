import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity, ArrowRight, Bell, BookHeart, Check, CheckCircle2,
  ChevronDown, CircleHelp, Clock3, Coffee, Heart, History, Home, Info, Languages,
  MapPin, Mic, MicOff, Moon, Phone, Plus, Send, Settings2, ShieldCheck, Sparkles, Sun, Volume2, X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

type Intent = 'REPORT_SYMPTOM' | 'ASK_MEDICINE' | 'CONFIRM_DOSE_TAKEN' | 'SNOOZE' | 'FEEL_WORSE' | 'EMERGENCY'
type Engine = 'browser' | 'wispr'
type AppPage = 'home' | 'today' | 'history' | 'dashboard' | 'plan' | 'alerts' | 'settings'
type Medicine = { name: string; dosage: string; timing: string; maxPerDay: number; minGapHours: number; durationDays: number; notes: string }
type CarePlan = { id: string; illness: string; medicines: Medicine[]; allergies: string[]; neverTake: string[]; parentMessage: string }
type DoseLog = { medicine: string; dosage: string; createdAt: string }
type SymptomReport = { text: string; intent: Intent; urgent: boolean; createdAt: string }
type Notification = { eventType: string; message: string; status: 'sent' | 'demo' | 'failed'; error?: string; createdAt: string }
type Bootstrap = {
  parent: { id: string; name: string; phone: string }
  child: { id: string; name: string; phone: string }
  link: { invite_code: string; consented_at: string }
  carePlan: CarePlan | null
  doseLogs: DoseLog[]
  symptomReports: SymptomReport[]
  notifications: Notification[]
  voiceSettings: { engine: Engine; language: string; captions: boolean; reduceMotion: boolean }
}

type RecognitionResult = { results: ArrayLike<ArrayLike<{ transcript: string }>> }
type Recognition = {
  lang: string
  interimResults: boolean
  onresult: ((event: RecognitionResult) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}
type VoiceInputAdapter = { start: (language: string, onText: (value: string) => void, onError: (message: string) => void, onFinish?: () => void) => void; stop: () => void }

class WebSpeechAdapter implements VoiceInputAdapter {
  private recognition: Recognition | null = null

  start(language: string, onText: (value: string) => void, onError: (message: string) => void, onFinish?: () => void) {
    const speechWindow = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
    const SpeechRecognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition
    if (!SpeechRecognition) {
      onError('Voice recognition is not available in this browser. You can still type or use Wispr Flow.')
      return
    }
    this.recognition = new SpeechRecognition()
    this.recognition.lang = language
    this.recognition.interimResults = false
    this.recognition.onresult = (event) => {
      const transcript = Array.from(event.results).map((result) => result[0]?.transcript || '').join(' ').trim()
      if (transcript) onText(transcript)
    }
    this.recognition.onerror = (event) => onError(event.error === 'not-allowed'
      ? 'Microphone permission is off. Allow it in your browser settings, or type your message.'
      : 'I could not hear that clearly. Please try again or type your message.')
    this.recognition.onend = () => onFinish?.()
    this.recognition.start()
  }

  stop() {
    this.recognition?.stop()
    this.recognition = null
  }
}

class WisprFlowAdapter implements VoiceInputAdapter {
  private readonly field: HTMLTextAreaElement | null
  constructor(field: HTMLTextAreaElement | null) { this.field = field }
  start(_language: string, _onText: (value: string) => void, _onError: (message: string) => void) {
    this.field?.focus()
  }
  stop() {}
}

const emptyMedicine: Medicine = {
  name: '', dosage: '', timing: '', maxPerDay: 4, minGapHours: 6, durationDays: 3, notes: '',
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`The care API returned an unexpected response (HTTP ${response.status}). Check the Vercel API deployment.`)
  }
  const result = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`)
  return result
}

function speak(text: string, language: string) {
  if (!('speechSynthesis' in window)) return
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = language
  utterance.rate = 0.9
  utterance.pitch = 1.03
  const voice = window.speechSynthesis.getVoices().find((candidate) => candidate.lang.toLowerCase().startsWith(language.toLowerCase().slice(0, 2)))
  if (voice) utterance.voice = voice
  window.speechSynthesis.speak(utterance)
}

async function localStorageKey() {
  const saved = window.localStorage.getItem('motherscare-device-key')
  let encoded = saved
  if (!encoded) {
    const raw = crypto.getRandomValues(new Uint8Array(32))
    encoded = btoa(String.fromCharCode(...raw))
    window.localStorage.setItem('motherscare-device-key', encoded)
  }
  const rawKey = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
  return crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function cacheOfflineData(value: Bootstrap) {
  const key = await localStorageKey()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(value))
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  const encoded = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  window.localStorage.setItem('motherscare-offline', `${encoded(iv)}.${encoded(new Uint8Array(ciphertext))}`)
}

async function readOfflineData(): Promise<Bootstrap | null> {
  const saved = window.localStorage.getItem('motherscare-offline')
  if (!saved) return null
  const [encodedIv, encodedCiphertext] = saved.split('.')
  if (!encodedIv || !encodedCiphertext) return null
  const key = await localStorageKey()
  const toBytes = (value: string) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toBytes(encodedIv) }, key, toBytes(encodedCiphertext))
  return JSON.parse(new TextDecoder().decode(plaintext)) as Bootstrap
}

function timeAgo(value: string) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60_000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  return new Date(value).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })
}

function formatTime(value: string) {
  return new Date(value).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
}

function motherTone(language: string, english: string, hindi: string, hinglish: string) {
  if (language === 'hi-IN') return hindi
  if (language === 'en') return hinglish
  return english
}

function MotherIllustration({ mood = 'calm', reduceMotion = false }: { mood?: 'calm' | 'listening' | 'happy' | 'worried'; reduceMotion?: boolean }) {
  return (
    <div className={`mother-art mother-${mood}`} aria-label="Illustration of a caring mother holding a warm cup" role="img">
      <div className="art-sun" />
      <div className="art-window"><span /><span /><span /><span /></div>
      <div className="art-shelf"><i /><i /><i /></div>
      <motion.div
        className="mother-figure"
        animate={reduceMotion ? {} : mood === 'listening' ? { rotate: [-1, 2, -1], y: [0, -2, 0] } : mood === 'happy' ? { y: [0, -4, 0] } : { y: [0, -2, 0] }}
        transition={{ duration: mood === 'happy' ? 0.75 : 3.2, repeat: Infinity, ease: 'easeInOut' }}
      >
        <div className="mother-hair" />
        <div className="mother-face"><span className="mother-bindi" /><i className="mother-eye eye-left" /><i className="mother-eye eye-right" /><span className="mother-smile" /></div>
        <div className="mother-neck" />
        <div className="mother-sari" />
        <div className="mother-blouse" />
        <div className="mother-arm arm-left" />
        <div className="mother-arm arm-right" />
        <div className="mother-cup"><Coffee size={18} strokeWidth={2.2} /><span className="steam" /><span className="steam steam-two" /></div>
        <div className="sari-dot dot-one" /><div className="sari-dot dot-two" /><div className="sari-dot dot-three" />
      </motion.div>
      <div className="art-plant"><i /><i /><i /><span /></div>
      {mood === 'listening' && <div className="art-listening-rings"><span /><span /><span /></div>}
      {mood === 'happy' && <Heart className="art-floating-heart" fill="currentColor" />}
      {mood === 'worried' && <span className="art-worry">I’m here</span>}
    </div>
  )
}

function App() {
  const [data, setData] = useState<Bootstrap | null>(null)
  const [page, setPage] = useState<AppPage>('home')
  const [isParent, setIsParent] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [usingOfflineData, setUsingOfflineData] = useState(false)
  const [draft, setDraft] = useState('')
  const [reply, setReply] = useState('')
  const [isThinking, setIsThinking] = useState(false)
  const [isListening, setIsListening] = useState(false)
  const [mood, setMood] = useState<'calm' | 'listening' | 'happy' | 'worried'>('calm')
  const [alertKind, setAlertKind] = useState<'none' | 'mom' | 'emergency'>('none')
  const [toast, setToast] = useState('')
  const [dateLabel] = useState(() => new Date().toLocaleDateString('en-IN', { weekday: 'long', month: 'long', day: 'numeric' }))
  const [todayKey] = useState(() => new Date().toDateString())
  const [error, setError] = useState('')
  const [sickMode, setSickMode] = useState(true)
  const [planDraft, setPlanDraft] = useState<CarePlan | null>(null)
  const [planSaving, setPlanSaving] = useState(false)
  const [planSaved, setPlanSaved] = useState(false)
  const [parentListening, setParentListening] = useState(false)
  const [dataDeleted, setDataDeleted] = useState(false)
  const [inputError, setInputError] = useState('')
  const messageField = useRef<HTMLTextAreaElement>(null)
  const parentNoteField = useRef<HTMLTextAreaElement>(null)
  const adapter = useRef<VoiceInputAdapter | null>(null)
  const parentAdapter = useRef<VoiceInputAdapter | null>(null)
  const planInitialized = useRef(false)

  const refresh = useCallback(async () => {
    try {
      const result = await request<Bootstrap>('/api/bootstrap')
      setUsingOfflineData(false)
      void cacheOfflineData(result).catch((reason: unknown) => console.error('Could not encrypt the offline care plan cache.', reason))
      setLoadError('')
      setData(result)
      if (!planInitialized.current) {
        setPlanDraft(result.carePlan ? structuredClone(result.carePlan) : {
          id: '',
          illness: 'Fever',
          medicines: [{ ...emptyMedicine }],
          allergies: [],
          neverTake: [],
          parentMessage: '',
        })
        planInitialized.current = true
      }
      return result
    } catch (reason) {
      const cached = await readOfflineData()
      if (!cached) throw reason
      setUsingOfflineData(true)
      setData(cached)
      setLoadError('')
      if (!planInitialized.current) {
        setPlanDraft(cached.carePlan ? structuredClone(cached.carePlan) : {
          id: '',
          illness: 'Fever',
          medicines: [{ ...emptyMedicine }],
          allergies: [],
          neverTake: [],
          parentMessage: '',
        })
        planInitialized.current = true
      }
      return cached
    }
  }, [])

  useEffect(() => {
    void refresh()
      .catch((reason: unknown) => setLoadError(reason instanceof Error ? reason.message : 'Could not load MothersCare.'))
      .finally(() => setLoading(false))
    const poll = window.setInterval(() => {
      void refresh().catch(() => undefined)
    }, 15_000)
    return () => window.clearInterval(poll)
  }, [refresh])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3500)
    return () => window.clearTimeout(timer)
  }, [toast])

  const childName = data?.child.name.split(' ')[0] || 'Aarav'
  const parentName = data?.parent.name.split(' ')[0] || 'Mom'
  const plan = data?.carePlan
  const medicine = plan?.medicines[0]
  const blockedMedicine = Boolean(medicine && plan && [...plan.allergies, ...plan.neverTake]
    .some((item) => item.trim().toLowerCase() === medicine.name.trim().toLowerCase()))
  const language = data?.voiceSettings.language || 'en-IN'
  const voiceEngine = data?.voiceSettings.engine || 'browser'
  const pageTitle = useMemo(() => ({
    home: 'A little care from home', today: 'Today’s care', history: 'Your care journal',
    dashboard: 'A little window into home', plan: 'Care plan', alerts: 'Care & updates', settings: 'Your preferences',
  }[page]), [page])

  const announce = useCallback((message: string, nextMood: 'calm' | 'listening' | 'happy' | 'worried' = 'calm') => {
    setReply(message)
    setMood(nextMood)
    speak(message, language)
  }, [language])

  useEffect(() => {
    const pollReminders = () => {
      if (usingOfflineData) return
      void request<{ reminders: Array<{ message: string }> }>('/api/reminders/pending')
        .then((result) => result.reminders.forEach((reminder) => announce(reminder.message)))
        .catch(() => undefined)
    }
    pollReminders()
    const timer = window.setInterval(pollReminders, 15_000)
    return () => window.clearInterval(timer)
  }, [announce, usingOfflineData])

  const sayCommand = useCallback(async (value: string) => {
    const text = value.trim()
    if (!text || isThinking) return
    setDraft('')
    setError('')
    setInputError('')
    setAlertKind('none')
    if (usingOfflineData) {
      const asksForMedicine = /\b(medicine|meds?|tablet|dawa|kaunsi dawa|kya loon|what should i take)\b/i.test(text)
      const confirmsDose = /\b(took|taken|tablet le|dawa le li|kha li)\b/i.test(text)
      const urgentOffline = /\b(103|104|105|fever.{0,8}1\d\d|breath|can.t breathe|chest pain|faint|blood|severe vomiting|saans|behosh|seene mein dard|khoon)\b/i.test(text)
      if (asksForMedicine) {
        if (blockedMedicine) {
          setAlertKind('mom')
          announce('This medicine matches Mom’s allergy or never-take list. I will not read it aloud. Please call Mom.', 'worried')
        } else if (plan && medicine) {
          const details = `${medicine.name}, ${medicine.dosage}. ${medicine.timing}. ${medicine.notes}${plan.parentMessage ? ` ${plan.parentMessage}` : ''}`
          announce(motherTone(language,
            `Your saved ${plan.illness.toLowerCase()} plan from Mom says: ${details}`,
            `Mom ke saved ${plan.illness.toLowerCase()} plan mein likha hai: ${details}`,
            `Mom ke saved ${plan.illness.toLowerCase()} plan mein hai: ${details}`))
        } else {
          setAlertKind('mom')
          announce('Beta, Mom hasn’t added a plan for this yet. I can’t reach her while offline. Please call her.', 'worried')
        }
      } else if (confirmsDose) {
        announce('I can’t record a dose while offline. Please reconnect before confirming, so Mom can be notified and the dose limits can be checked.', 'worried')
      } else {
        setAlertKind(urgentOffline ? 'emergency' : 'mom')
        announce(urgentOffline
          ? 'I can’t reach Mom right now. Please call her and contact a doctor or emergency services. Call 112 in India for emergency help.'
          : 'I can’t reach Mom right now, so I can’t send an alert. Please call her directly.', 'worried')
      }
      return
    }
    setIsThinking(true)
    setMood('listening')
    try {
      const { intent } = await request<{ intent: Intent; urgent: boolean }>('/api/intent', {
        method: 'POST', body: JSON.stringify({ text }),
      })
      if (intent === 'ASK_MEDICINE') {
        if (!plan || !plan.medicines.length) {
          const symptomResult = await request<{ notification: { status: string } }>('/api/alerts/no-plan', {
            method: 'POST', body: JSON.stringify({ text: `Asked for medicine: ${text}` }),
          })
          setAlertKind('mom')
          const message = motherTone(language,
            'Beta, Mom hasn’t added a plan for this yet. I’m letting her know.',
            'Beta, Mom ne abhi iske liye plan nahi likha hai. Main unhe bata rahi hoon.',
            'Beta, Mom ne abhi iske liye plan add nahi kiya hai. Main unhe bata rahi hoon.')
          announce(message, 'worried')
          setToast(symptomResult.notification.status === 'sent' ? 'WhatsApp accepted Mom’s alert.' : 'I’ve added an alert to Mom’s dashboard.')
          return
        }
        const blocked = Boolean(medicine && [...plan.allergies, ...plan.neverTake].some((item) => {
          const entry = item.trim().toLowerCase()
          const name = medicine.name.trim().toLowerCase()
          return entry === name || entry.startsWith(`${name} `) || name.startsWith(`${entry} `)
        }))
        if (blocked || !medicine) {
          setAlertKind('mom')
          announce(motherTone(language,
            'I can’t read this medicine because it matches Mom’s allergy or never-take list. Please call her now.',
            'Yeh dawa allergy ya never-take list mein hai. Main ise nahi padhungi. Please abhi Mom ko call karo.',
            'Yeh medicine allergy ya never-take list mein hai, so main ise nahi padhungi. Please Mom ko call karo.'), 'worried')
          return
        }
        const details = `${medicine.name}, ${medicine.dosage}. ${medicine.timing}. ${medicine.notes}${plan.parentMessage ? ` ${plan.parentMessage}` : ''}`
        announce(motherTone(language,
          `Your saved ${plan.illness.toLowerCase()} plan from Mom says: ${details}`,
          `Mom ke saved ${plan.illness.toLowerCase()} plan mein likha hai: ${details}`,
          `Mom ke saved ${plan.illness.toLowerCase()} plan mein hai: ${details}`), 'calm')
        return
      }
      if (intent === 'CONFIRM_DOSE_TAKEN') {
        const result = await request<{ medicine: string; dosage: string; nextDue: string; notification: { status: string; error?: string } }>('/api/doses/confirm', {
          method: 'POST', body: JSON.stringify({}),
        })
        await refresh()
        announce(motherTone(language,
          `Good job, beta. I’ve marked ${result.medicine}, ${result.dosage}, as taken. Your saved plan says the next dose is due after ${medicine?.minGapHours || 6} hours, around ${result.nextDue}.`,
          `Shabash, beta. ${result.medicine}, ${result.dosage}, lene ka note kar liya. Tumhare plan ke mutabik agli dose ${medicine?.minGapHours || 6} ghante baad, lagbhag ${result.nextDue} par hai.`,
          `Good job, beta. ${result.medicine}, ${result.dosage}, taken mark kar diya. Saved plan ke mutabik next dose ${medicine?.minGapHours || 6} hours baad, around ${result.nextDue} par hai.`), 'happy')
        setToast(result.notification.status === 'sent'
          ? 'Dose logged. WhatsApp accepted Mom’s alert.'
          : result.notification.status === 'failed'
            ? `Dose logged, but WhatsApp could not be sent: ${result.notification.error || 'check API settings'}.`
            : 'Dose logged. Demo alert added to Mom’s dashboard.')
        return
      }
      if (intent === 'SNOOZE') {
        const result = await request<{ message: string }>('/api/doses/snooze', { method: 'POST', body: JSON.stringify({}) })
        announce(motherTone(language,
          result.message,
          'Theek hai, thodi der baad yaad dilaungi. Abhi koi dose note nahi ki hai.',
          'Theek hai, thodi der baad remind karungi. Abhi koi dose log nahi ki hai.'))
        setToast('Reminder snoozed. No dose was logged.')
        return
      }
      const result = await request<{ intent: Intent; urgent: boolean; notification: { status: string; error?: string } }>('/api/symptoms', {
        method: 'POST', body: JSON.stringify({ text }),
      })
      await refresh()
      if (result.intent === 'EMERGENCY') {
        setAlertKind('emergency')
        announce(motherTone(language,
          'I’m here, beta. I’ve sent Mom an urgent alert. Please contact a doctor or emergency services now. You can call Mom or call 112 for emergency help in India.',
          'Beta, main yahin hoon. Maine Mom ko urgent alert bhej diya hai. Please abhi doctor ya emergency services se baat karo. Mom ko call karo ya India mein 112 dial karo.',
          'Beta, main yahin hoon. Mom ko urgent alert bhej diya hai. Please abhi doctor ya emergency services se baat karo. Mom ya India mein 112 ko call kar sakte ho.'), 'worried')
        setToast(result.notification.status === 'sent' ? 'WhatsApp accepted the urgent alert.' : 'Urgent alert saved. Please call Mom now.')
      } else if (result.intent === 'FEEL_WORSE') {
        setAlertKind('mom')
        announce(motherTone(language,
          'I’m here, beta. I’ve let Mom know you’re feeling worse. Please call her so she can check in.',
          'Beta, main yahin hoon. Maine Mom ko bata diya hai ki tabiyat aur kharab lag rahi hai. Please unhe call karo.',
          'Beta, main yahin hoon. Mom ko bata diya hai ki tumhe worse lag raha hai. Please unhe call karo.'), 'worried')
        setToast(result.notification.status === 'sent' ? 'WhatsApp accepted Mom’s alert.' : 'Your update is in Mom’s dashboard.')
      } else if (result.urgent) {
        setAlertKind('emergency')
        announce('I’m here, beta. I’ve sent Mom an urgent alert. Please contact a doctor or emergency services now.', 'worried')
        setToast(result.notification.status === 'sent' ? 'WhatsApp accepted the urgent alert.' : 'Urgent alert saved. Please call Mom now.')
      } else if (!plan) {
        setAlertKind('mom')
        announce(motherTone(language,
          'Beta, Mom hasn’t added a plan for this yet. I’m letting her know.',
          'Beta, Mom ne abhi iske liye plan nahi likha hai. Main unhe bata rahi hoon.',
          'Beta, Mom ne abhi iske liye plan add nahi kiya hai. Main unhe bata rahi hoon.'), 'worried')
        setToast(result.notification.status === 'sent' ? 'WhatsApp accepted Mom’s alert.' : 'I’ve added an alert to Mom’s dashboard.')
      } else {
        announce(motherTone(language,
          `I heard: ${text}. I’ve let Mom know. Would you like me to read your saved ${plan.illness.toLowerCase()} plan?`,
          `Maine suna: ${text}. Mom ko bata diya hai. Kya main tumhara saved ${plan.illness.toLowerCase()} plan padhun?`,
          `Maine suna: ${text}. Mom ko bata diya. Kya main tumhara saved ${plan.illness.toLowerCase()} plan padhun?`), 'calm')
        setToast(result.notification.status === 'sent' ? 'WhatsApp accepted Mom’s alert.' : 'Your update is in Mom’s dashboard.')
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'Something went wrong. Please try again.'
      setError(message)
      setMood('worried')
      setReply(message)
      speak(message, language)
    } finally {
      setIsThinking(false)
    }
  }, [announce, blockedMedicine, isThinking, language, medicine, plan, refresh, usingOfflineData])

  const startListening = () => {
    setError('')
    setInputError('')
    if (voiceEngine === 'wispr') {
      adapter.current = new WisprFlowAdapter(messageField.current)
      adapter.current.start(language, setDraft, setInputError)
      setReply('Ready for Wispr Flow. Say your words and they’ll appear here; tap Send when you’re ready.')
      setTimeout(() => messageField.current?.focus(), 0)
      return
    }
    adapter.current = new WebSpeechAdapter()
    setIsListening(true)
    setMood('listening')
    adapter.current.start(language, (transcript) => {
      setIsListening(false)
      setDraft(transcript)
      void sayCommand(transcript)
    }, (message) => {
      setInputError(message)
      setIsListening(false)
      setMood('calm')
    }, () => setIsListening(false))
  }

  const stopListening = () => {
    adapter.current?.stop()
    setIsListening(false)
    setMood('calm')
  }

  const setEngine = async (engine: Engine) => {
    if (!data) return
    try {
      const settings = { ...data.voiceSettings, engine }
      await request('/api/voice-settings', { method: 'PUT', body: JSON.stringify(settings) })
      setData({ ...data, voiceSettings: settings })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save your voice setting.')
    }
  }

  const setLanguage = async (nextLanguage: string) => {
    if (!data) return
    try {
      const settings = { ...data.voiceSettings, language: nextLanguage }
      await request('/api/voice-settings', { method: 'PUT', body: JSON.stringify(settings) })
      setData({ ...data, voiceSettings: settings })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save your language.')
    }
  }

  const dictateParentNote = () => {
    parentAdapter.current = voiceEngine === 'wispr'
      ? new WisprFlowAdapter(parentNoteField.current)
      : new WebSpeechAdapter()
    setParentListening(voiceEngine === 'browser')
    parentAdapter.current.start(language, (transcript) => {
      setPlanDraft((current) => current ? { ...current, parentMessage: `${current.parentMessage}${current.parentMessage ? ' ' : ''}${transcript}` } : current)
      setParentListening(false)
    }, (message) => {
      setError(message)
      setParentListening(false)
    }, () => setParentListening(false))
  }

  const deleteDemoData = async () => {
    if (!window.confirm('Delete the linked demo account, care plan, dose history, symptom reports, and notifications from this device? This cannot be undone.')) return
    try {
      await request('/api/data', { method: 'DELETE' })
      window.localStorage.removeItem('motherscare-offline')
      window.localStorage.removeItem('motherscare-device-key')
      setDataDeleted(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete the data.')
    }
  }

  const savePlan = async () => {
    if (!planDraft) return
    setPlanSaving(true)
    setError('')
    setPlanSaved(false)
    try {
      const result = await request<{ carePlan: CarePlan }>('/api/care-plan', {
        method: 'PUT', body: JSON.stringify(planDraft),
      })
      setData((current) => current ? { ...current, carePlan: result.carePlan } : current)
      setPlanSaved(true)
      setToast('Care plan saved. It’s ready to read aloud.')
      window.setTimeout(() => setPlanSaved(false), 3500)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the care plan.')
    } finally {
      setPlanSaving(false)
    }
  }

  if (loading) {
    return <main className="loading-screen"><div className="loading-mark"><Heart fill="currentColor" /></div><p>Opening a little care from home…</p></main>
  }
  if (dataDeleted) {
    return <main className="loading-screen"><div className="error-card"><CheckCircle2 /><h1>Your data has been deleted.</h1><p>The local demo account, linked care plan, and activity history were removed from this device.</p></div></main>
  }
  if (loadError || !data) {
    return <main className="loading-screen"><div className="error-card"><Heart fill="currentColor" /><h1>We can’t reach home just yet.</h1><p>{loadError || 'The care service is unavailable.'}</p><button className="button-primary" onClick={() => window.location.reload()}>Try again</button><small>Start the app with <code>npm run dev</code>.</small></div></main>
  }

  const childPages: { id: AppPage; label: string; icon: typeof Home }[] = [
    { id: 'home', label: 'Home', icon: Home }, { id: 'today', label: 'Today', icon: BookHeart },
    { id: 'history', label: 'Journal', icon: History }, { id: 'settings', label: 'Settings', icon: Settings2 },
  ]
  const parentPages: { id: AppPage; label: string; icon: typeof Home }[] = [
    { id: 'dashboard', label: 'Overview', icon: Home }, { id: 'plan', label: 'Care plan', icon: BookHeart },
    { id: 'alerts', label: 'Updates', icon: Bell }, { id: 'settings', label: 'Settings', icon: Settings2 },
  ]
  const pages = isParent ? parentPages : childPages
  const setSetting = async (key: 'captions' | 'reduceMotion', value: boolean) => {
    if (!data) return
    const settings = { ...data.voiceSettings, [key]: value }
    try {
      await request('/api/voice-settings', { method: 'PUT', body: JSON.stringify(settings) })
      setData({ ...data, voiceSettings: settings })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save your preference.')
    }
  }

  return (
    <div className={`app-shell ${!isParent && sickMode ? 'sick-mode' : ''} ${data.voiceSettings.reduceMotion ? 'reduce-motion' : ''}`}>
      <header className="topbar">
        <button className="brand" onClick={() => setPage(isParent ? 'dashboard' : 'home')} aria-label="Go to home">
          <span className="brand-mark"><Heart fill="currentColor" strokeWidth={1.6} /></span>
          <span className="brand-words"><b>MothersCare</b><small>voice</small></span>
        </button>
        <div className="header-note"><span className="status-dot" /> A little care from home</div>
        <div className="header-actions">
          <span className={`voice-indicator ${voiceEngine}`}><span className="indicator-dot" />Voice: {voiceEngine === 'wispr' ? 'Wispr Flow' : 'Browser'}</span>
          <button className="role-switch" onClick={() => { setIsParent(!isParent); setPage(!isParent ? 'dashboard' : 'home'); setError('') }}>
            <span className="role-avatar">{isParent ? 'M' : 'A'}</span>
            <span className="role-label">{isParent ? 'Parent view' : 'Student view'}</span>
            <ChevronDown size={15} />
          </button>
        </div>
      </header>

      <div className="app-layout">
        <aside className="side-nav">
          <div className="nav-eyebrow">{isParent ? 'YOUR FAMILY' : 'YOUR LITTLE SPACE'}</div>
          <div className="family-mini">
            <div className={`family-avatar ${isParent ? 'avatar-child' : ''}`}>{isParent ? 'A' : 'M'}<span /></div>
            <div><b>{isParent ? childName : parentName}</b><small>{isParent ? 'Your child · connected' : 'Your mum · connected'}</small></div>
            <span className="connected-check"><Check size={12} /></span>
          </div>
          <nav aria-label={isParent ? 'Parent navigation' : 'Student navigation'}>
            {pages.map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => { setPage(id); setError('') }} className={`nav-link ${page === id ? 'selected' : ''}`}>
                <Icon size={18} strokeWidth={1.8} /><span>{label}</span>
                {id === 'alerts' && data.notifications.length > 0 && <span className="nav-count">{data.notifications.length}</span>}
              </button>
            ))}
          </nav>
          {!isParent && <div className="sidebar-care-note"><span><Coffee size={19} /></span><b>Take it slow</b><p>You don’t have to do this alone.</p></div>}
          {isParent && <div className="sidebar-care-note parent-note"><span><Heart size={19} /></span><b>Always connected</b><p>Updates from {childName} appear here.</p></div>}
          <button className="sidebar-help" onClick={() => setPage('settings')}><CircleHelp size={17} />Need a little help?</button>
        </aside>

        <main className="main-content">
          <div className="page-heading">
            <div className="heading-crumb"><span>{isParent ? 'PARENT SPACE' : 'STUDENT SPACE'}</span><ArrowRight size={12} /><span>{pageTitle}</span></div>
            <div className="heading-main">
              <div><h1>{pageTitle}</h1><p>{isParent ? `Checking in on ${childName}, from wherever you are.` : `Hey ${childName}, Mom’s here whenever you need her.`}</p></div>
              <div className="heading-date"><span><Sun size={15} /></span>{dateLabel}</div>
            </div>
          </div>

          {error && <div className="inline-error" role="alert"><Info size={16} /><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X size={15} /></button></div>}

          <AnimatePresence mode="wait">
            <motion.div key={`${isParent}-${page}`} className="page-content" initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }}>
              {!isParent && page === 'home' && (
                <div className="child-home">
                  <section className="welcome-card">
                    <div className="welcome-copy">
                      <div className="day-tag"><Sparkles size={14} /> YOUR MOMENT OF CARE</div>
                      <h2>Rest easy,<br /><em>{childName}.</em></h2>
                      <p>Tell me what’s going on. I’ll read back exactly what Mom saved for you.</p>
                      <div className="care-promise"><ShieldCheck size={17} /><span>Only Mom’s saved care plan. Never a guess.</span></div>
                    </div>
                    <MotherIllustration mood={isListening ? 'listening' : mood} reduceMotion={data.voiceSettings.reduceMotion} />
                    <div className="welcome-flower">✿</div>
                  </section>

                  <section className="talk-card">
                    <div className="talk-heading">
                      <div><span className="section-kicker">I’M RIGHT HERE</span><h2>What do you need, beta?</h2></div>
                      <span className="private-chip"><ShieldCheck size={14} /> Just between us</span>
                    </div>
                    <div className="talk-controls">
                      <div className={`mic-orbit ${isListening ? 'listening' : ''} ${isThinking ? 'thinking' : ''}`}>
                        <button className={`mic-button ${isListening ? 'mic-active' : ''}`} onClick={isListening ? stopListening : startListening} disabled={isThinking} aria-label={isListening ? 'Stop listening' : 'Talk to Mom'}>
                          {isListening ? <MicOff size={28} fill="currentColor" /> : <Mic size={29} fill="currentColor" />}
                        </button>
                      </div>
                      <span className="mic-label">{isThinking ? 'Mom is listening…' : isListening ? 'Listening, beta…' : 'Tap to talk to Mom'}</span>
                      <div className="suggestion-row">
                        {['I have a fever', 'What medicine?', 'I took my tablet'].map((phrase) => <button key={phrase} onClick={() => void sayCommand(phrase)} disabled={isThinking}>{phrase}<ArrowRight size={12} /></button>)}
                      </div>
                    </div>
                    <div className="message-entry">
                      <textarea
                        ref={messageField}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sayCommand(draft) } }}
                        placeholder={voiceEngine === 'wispr' ? 'Tap here, then dictate with Wispr Flow…' : 'Or type a little note…'}
                        rows={1}
                        aria-label="Type or dictate a message to Mom"
                      />
                      <button className="send-button" onClick={() => void sayCommand(draft)} disabled={!draft.trim() || isThinking} aria-label="Send message"><Send size={17} /></button>
                    </div>
                    {inputError && <p className="field-note error-note">{inputError}</p>}
                    <div className="input-hint">{voiceEngine === 'wispr' ? 'Wispr Flow works right in this focused field.' : 'Your voice stays private when the local intent mode is used.'}</div>
                    {data.voiceSettings.captions && (reply || isThinking) && (
                      <div className={`spoken-reply ${mood === 'worried' ? 'reply-worried' : ''}`} aria-live="polite">
                        <span className="reply-icon"><Volume2 size={17} /></span>
                        <div><small>{isThinking ? 'MOM IS THINKING' : 'MOM SAYS'}</small><p>{isThinking ? 'One moment, beta…' : reply}</p></div>
                        {!isThinking && <button aria-label="Read response aloud" onClick={() => speak(reply, language)}><Volume2 size={15} /></button>}
                      </div>
                    )}
                    {alertKind !== 'none' && <div className="urgent-actions"><a href={`tel:${data.parent.phone.replace(/[^\d+]/g, '')}`}><Phone size={16} /> Call Mom</a>{alertKind === 'emergency' && <><a href="tel:112"><Phone size={16} /> Call 112 emergency help</a><a href="https://www.google.com/maps/search/hospital+near+me/" target="_blank" rel="noreferrer"><MapPin size={16} /> Find nearby help</a></>}</div>}
                  </section>

                  <div className="child-lower-grid">
                    <section className="mini-plan-card">
                      <div className="mini-card-title"><span className="mini-icon amber"><BookHeart size={17} /></span><div><small>YOUR SAVED PLAN</small><h3>{plan?.illness || 'No plan yet'}</h3></div><button onClick={() => setPage('today')} aria-label="See today's care"><ArrowRight size={16} /></button></div>
                      {medicine && !blockedMedicine ? <div className="mini-medicine"><b>{medicine.name} <span>{medicine.dosage}</span></b><small><Clock3 size={13} /> {medicine.timing}</small></div> : <p className="empty-care">{blockedMedicine ? 'This medicine matches the allergy or never-take list. Please call Mom.' : 'Mom hasn’t added a plan yet. Ask her to add one.'}</p>}
                    </section>
                    <section className="mom-note-card">
                      <span className="note-spark">“</span><small>A LITTLE NOTE FROM MOM</small>
                      <p>{plan?.parentMessage || 'A note from Mom will show up here when she adds a care plan.'}</p>
                      <span className="note-sign">With love, {parentName} <Heart size={13} fill="currentColor" /></span>
                    </section>
                  </div>
                  <div className="disclaimer"><Info size={14} /><span>MothersCare reads guidance your parent saved. It isn’t a doctor or a substitute for medical care.</span></div>
                </div>
              )}

              {!isParent && page === 'today' && (
                <div className="content-column">
                  <div className="section-banner"><div className="banner-icon"><BookHeart /></div><div><small>MADE WITH LOVE, SAVED BY MOM</small><h2>{plan?.illness || 'No care plan saved yet'}</h2><p>Your plan is read-only here, just the way Mom left it.</p></div></div>
                  {medicine && !blockedMedicine ? (
                    <>
                      <section className="medicine-detail">
                        <div className="medicine-number">01</div><div className="medicine-content"><small>MEDICINE FROM MOM’S PLAN</small><h3>{medicine.name}</h3><span className="dosage-pill">{medicine.dosage}</span>
                          <div className="medicine-instructions"><div><Clock3 size={17} /><span><b>When</b>{medicine.timing}</span></div><div><Activity size={17} /><span><b>Mom’s note</b>{medicine.notes}</span></div><div><ShieldCheck size={17} /><span><b>Plan limits</b>At most {medicine.maxPerDay} doses a day · wait at least {medicine.minGapHours} hours between doses</span></div></div>
                          <button className="button-primary read-plan-button" onClick={() => void sayCommand('What medicine should I take?')}><Volume2 size={17} /> Read my plan to me</button>
                        </div>
                      </section>
                      <div className="safety-strip"><ShieldCheck size={18} /><p><b>Just Mom’s words, never a guess.</b> If something doesn’t feel right, call Mom or a doctor. This app can’t diagnose or recommend treatment.</p></div>
                    </>
                  ) : <div className="empty-panel"><BookHeart /><h3>{blockedMedicine ? 'Please check with Mom first' : 'Nothing saved just yet'}</h3><p>{blockedMedicine ? 'This medicine appears in the allergy or never-take list, so it will not be read aloud.' : 'Mom hasn’t added a plan. Send her a note and we’ll let her know.'}</p><button className="button-primary" onClick={() => blockedMedicine ? window.location.href = `tel:${data.parent.phone.replace(/[^\d+]/g, '')}` : setPage('home')}>{blockedMedicine ? 'Call Mom' : 'Talk to Mom'}</button></div>}
                </div>
              )}

              {!isParent && page === 'history' && (
                <div className="content-column">
                  <div className="section-banner"><div className="banner-icon green"><History /></div><div><small>A GENTLE LITTLE RECORD</small><h2>Your care journal</h2><p>Only you and Mom can see these updates.</p></div></div>
                  <div className="timeline">
                    {[...data.doseLogs.map((entry) => ({ kind: 'dose' as const, date: entry.createdAt, text: `${entry.medicine} · ${entry.dosage}`, note: 'Dose taken' })),
                      ...data.symptomReports.map((entry) => ({ kind: entry.urgent ? 'urgent' as const : 'symptom' as const, date: entry.createdAt, text: entry.text, note: entry.urgent ? 'Mom was urgently alerted' : 'Mom was notified' }))]
                      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).map((entry, index) => (
                        <div className="timeline-item" key={`${entry.date}-${index}`}><div className={`timeline-dot ${entry.kind}`} /> <div className="timeline-card"><div><span>{entry.note}</span><time>{timeAgo(entry.date)} · {formatTime(entry.date)}</time></div><p>{entry.text}</p></div></div>
                      ))}
                    {!data.doseLogs.length && !data.symptomReports.length && <div className="empty-panel"><Heart /><h3>Your journal is quiet</h3><p>When you share something with Mom, it’ll gently show up here.</p></div>}
                  </div>
                </div>
              )}

              {isParent && page === 'dashboard' && (
                <div className="parent-dashboard">
                  <section className="parent-welcome">
                    <div className="parent-welcome-copy"><span className="section-kicker">YOUR LITTLE WINDOW INTO HOME</span><h2>Good to see you,<br /><em>{parentName}.</em></h2><p>Here’s how {childName} is doing today.</p><a className="call-child-button" href={`tel:${data.child.phone.replace(/[^\d+]/g, '')}`}><Phone size={16} fill="currentColor" /> Call {childName}</a></div>
                    <div className="child-portrait"><div className="portrait-halo" /><div className="portrait-hair" /><div className="portrait-face"><span /><i /><i /></div><div className="portrait-body" /><span className="portrait-status">Resting at hostel <i /></span><span className="portrait-heart"><Heart size={16} fill="currentColor" /></span></div>
                    <span className="parent-decoration">✿</span>
                  </section>
                  <div className="stat-grid">
                    <div className="stat-card"><span className="stat-icon peach"><Activity size={17} /></span><div><small>LAST CHECK-IN</small><b>{data.symptomReports[0] ? timeAgo(data.symptomReports[0].createdAt) : 'All quiet'}</b><span>{data.symptomReports[0]?.text || 'No symptoms shared yet'}</span></div></div>
                    <div className="stat-card"><span className="stat-icon green"><CheckCircle2 size={17} /></span><div><small>DOSES TODAY</small><b>{data.doseLogs.filter((log) => new Date(log.createdAt).toDateString() === todayKey).length} logged</b><span>{medicine ? `${medicine.name} · every ${medicine.minGapHours} hours` : 'No active plan'}</span></div></div>
                    <div className="stat-card"><span className="stat-icon amber"><Bell size={17} /></span><div><small>CARE PLAN</small><b>{plan?.illness || 'Not set up'}</b><span>{medicine ? `${medicine.maxPerDay} doses max per day` : 'Add a plan to get started'}</span></div></div>
                  </div>
                  <div className="dashboard-columns">
                    <section className="dashboard-panel activity-panel"><div className="panel-title"><div><small>RECENTLY, FROM AARAV</small><h3>Little updates</h3></div><button onClick={() => setPage('alerts')}>See all <ArrowRight size={14} /></button></div>
                      {[...data.symptomReports.map((entry) => ({ date: entry.createdAt, kind: entry.urgent ? 'urgent' : 'symptom', title: entry.urgent ? 'Urgent check-in' : 'Feeling unwell', note: entry.text })),
                        ...data.doseLogs.map((entry) => ({ date: entry.createdAt, kind: 'dose', title: 'Dose taken', note: `${entry.medicine} · ${entry.dosage}` }))]
                        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 4).map((item, index) => (
                          <div className="activity-row" key={`${item.date}-${index}`}><span className={`activity-type ${item.kind}`}><i /></span><div><b>{item.title}</b><p>{item.note}</p></div><time>{timeAgo(item.date)}</time></div>
                        ))}
                      {!data.symptomReports.length && !data.doseLogs.length && <div className="quiet-state"><span>☕</span><p>Nothing new right now. {childName}’s updates will appear here.</p></div>}
                    </section>
                    <section className="dashboard-panel plan-preview"><div className="panel-title"><div><small>CARE FROM YOU</small><h3>{plan?.illness || 'No plan yet'}</h3></div><button onClick={() => setPage('plan')} aria-label="Edit plan"><ArrowRight size={16} /></button></div>
                      {medicine ? <><div className="preview-medicine"><div className="medicine-icon"><BookHeart size={18} /></div><div><b>{medicine.name}</b><span>{medicine.dosage} · {medicine.timing}</span></div></div><p className="preview-message">“{plan?.parentMessage || 'A little note from you goes a long way.'}”</p></> : <button className="button-primary" onClick={() => setPage('plan')}><Plus size={16} /> Add a care plan</button>}
                    </section>
                  </div>
                  <div className="link-card"><div><span className="link-icon"><ShieldCheck size={18} /></span><div><b>Your accounts are linked</b><p>Invite code <strong>{data.link.invite_code}</strong> · linked with consent</p></div></div><span className="linked-pill"><span /> Connected</span></div>
                  <div className="disclaimer"><Info size={14} /><span>Care plans share your guidance, not medical advice. For urgent symptoms, contact a doctor or emergency services.</span></div>
                </div>
              )}

              {isParent && page === 'plan' && planDraft && (
                <div className="content-column plan-builder">
                  <div className="section-banner"><div className="banner-icon"><BookHeart /></div><div><small>WRITTEN WITH A WHOLE LOT OF LOVE</small><h2>Leave a little care behind</h2><p>{childName} will hear only the plan you save here.</p></div></div>
                  <section className="form-panel">
                    <div className="form-section-title"><span>01</span><div><h3>What are you caring for?</h3><p>One plan for a particular illness or symptom.</p></div></div>
                    <label className="field-label">Plan name<input value={planDraft.illness} onChange={(event) => setPlanDraft({ ...planDraft, illness: event.target.value })} placeholder="e.g. Fever, cold & cough" /></label>
                    <div className="form-section-title medication-title"><span>02</span><div><h3>Medicine, exactly as prescribed</h3><p>Only save medicine and dosage guidance you have from a clinician.</p></div></div>
                    {planDraft.medicines.map((item, index) => (
                      <div className="medicine-form-card" key={index}>
                        <div className="medicine-form-heading"><BookHeart size={16} /><span>MEDICINE {String(index + 1).padStart(2, '0')}</span>{index > 0 && <button aria-label="Remove medicine" onClick={() => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.filter((_, itemIndex) => itemIndex !== index) })}><X size={15} /></button>}</div>
                        <div className="form-field-grid"><label className="field-label">Medicine name<input value={item.name} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, name: event.target.value } : medicineItem) })} placeholder="Enter exact name" /></label><label className="field-label">Dosage<input value={item.dosage} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, dosage: event.target.value } : medicineItem) })} placeholder="e.g. 500 mg" /></label></div>
                        <label className="field-label">When to take it<input value={item.timing} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, timing: event.target.value } : medicineItem) })} placeholder="e.g. Every 6 hours, after food" /></label>
                        <div className="form-field-grid three-fields"><label className="field-label">Maximum doses per day<input type="number" min="1" max="24" value={item.maxPerDay} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, maxPerDay: Number(event.target.value) } : medicineItem) })} /></label><label className="field-label">Minimum hours between doses<input type="number" min="0.5" step="0.5" value={item.minGapHours} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, minGapHours: Number(event.target.value) } : medicineItem) })} /></label><label className="field-label">Plan duration (days)<input type="number" min="1" max="365" value={item.durationDays} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, durationDays: Number(event.target.value) } : medicineItem) })} /></label></div>
                        <label className="field-label">Special notes<textarea rows={2} value={item.notes} onChange={(event) => setPlanDraft({ ...planDraft, medicines: planDraft.medicines.map((medicineItem, itemIndex) => itemIndex === index ? { ...medicineItem, notes: event.target.value } : medicineItem) })} placeholder="e.g. Take after food; do not take on an empty stomach." /></label>
                      </div>
                    ))}
                    <button className="add-medicine-button" onClick={() => setPlanDraft({ ...planDraft, medicines: [...planDraft.medicines, { ...emptyMedicine }] })}><Plus size={16} /> Add another medicine</button>
                    <div className="form-section-title medication-title"><span>03</span><div><h3>Keep your child safe</h3><p>We check these before reading any medicine aloud.</p></div></div>
                    <div className="form-field-grid"><label className="field-label">Allergies<input value={planDraft.allergies.join(', ')} onChange={(event) => setPlanDraft({ ...planDraft, allergies: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) })} placeholder="Separate with commas" /></label><label className="field-label">Never take<input value={planDraft.neverTake.join(', ')} onChange={(event) => setPlanDraft({ ...planDraft, neverTake: event.target.value.split(',').map((item) => item.trim()).filter(Boolean) })} placeholder="Separate with commas" /></label></div>
                    <div className="form-section-title medication-title"><span>04</span><div><h3>A message from you</h3><p>Something comforting to read after the care instructions.</p></div></div>
                    <label className="field-label personal-message">Your voice, in your words<textarea ref={parentNoteField} rows={3} value={planDraft.parentMessage} onChange={(event) => setPlanDraft({ ...planDraft, parentMessage: event.target.value })} placeholder="Dictate with Wispr Flow or type a little note…" /><button className="dictate-note-button" type="button" onClick={dictateParentNote}><Mic size={14} />{parentListening ? 'Listening…' : voiceEngine === 'wispr' ? 'Focus this note for Wispr Flow' : 'Dictate this note'}</button></label>
                    <div className="save-plan-row"><div><ShieldCheck size={16} /><span>Health details are encrypted at rest on the server.</span></div><button className="button-primary" onClick={() => void savePlan()} disabled={planSaving}>{planSaved ? <Check size={16} /> : <CheckCircle2 size={16} />}{planSaving ? 'Saving…' : planSaved ? 'Saved with love' : 'Save care plan'}</button></div>
                  </section>
                  <div className="disclaimer"><Info size={14} /><span>Please use clinician-provided guidance only. This app does not provide medical advice.</span></div>
                </div>
              )}

              {isParent && page === 'alerts' && (
                <div className="content-column"><div className="section-banner"><div className="banner-icon peach"><Bell /></div><div><small>CHECK IN, WHENEVER YOU LIKE</small><h2>Updates from {childName}</h2><p>Dose confirmations, symptoms and alerts all in one place.</p></div></div>
                  <div className="alert-list">{data.notifications.map((item, index) => <div className={`alert-card ${item.eventType === 'emergency' || item.eventType === 'feeling_worse' ? 'urgent-alert' : ''}`} key={`${item.createdAt}-${index}`}><div className="alert-icon">{item.eventType === 'dose_taken' ? <CheckCircle2 size={17} /> : item.eventType === 'emergency' ? <Activity size={17} /> : <Heart size={17} />}</div><div className="alert-content"><div><b>{item.eventType.replaceAll('_', ' ')}</b><time>{timeAgo(item.createdAt)} · {formatTime(item.createdAt)}</time></div><p>{item.message}</p><span className={`delivery-status ${item.status}`}>{item.status === 'sent' ? 'Accepted by WhatsApp' : item.status === 'failed' ? `Not sent${item.error ? ` · ${item.error}` : ''}` : 'Demo alert · configure WhatsApp to deliver'}</span></div></div>)}
                    {!data.notifications.length && <div className="empty-panel"><Bell /><h3>No new updates</h3><p>When {childName} checks in, you’ll find it here.</p></div>}</div>
                </div>
              )}

              {page === 'settings' && (
                <div className="content-column settings-page">
                  <div className="section-banner"><div className="banner-icon amber"><Settings2 /></div><div><small>MAKE IT FEEL LIKE YOURS</small><h2>A few little preferences</h2><p>Comfort first. Your voice settings stay on this device.</p></div></div>
                  <section className="settings-card"><div className="settings-group-heading"><Languages size={18} /><div><b>Your language</b><p>Choose what feels natural to speak and hear.</p></div></div><div className="language-options">{[['en-IN', 'English', 'A little English'], ['hi-IN', 'Hindi', 'हिन्दी में'], ['en', 'Hinglish', 'Hindi + English']].map(([value, name, subtitle]) => <button key={value} className={language === value ? 'active' : ''} onClick={() => void setLanguage(value)}><span><b>{name}</b><small>{subtitle}</small></span>{language === value && <CheckCircle2 size={18} />}</button>)}</div></section>
                  <section className="settings-card"><div className="settings-group-heading"><Mic size={18} /><div><b>Your voice engine</b><p>Wispr Flow works through system dictation. Browser voice is a built-in fallback.</p></div></div><div className="engine-options"><button className={voiceEngine === 'wispr' ? 'active' : ''} onClick={() => void setEngine('wispr')}><span className="engine-status" /><span><b>Wispr Flow</b><small>System-wide dictation · tap a text field first</small></span>{voiceEngine === 'wispr' && <CheckCircle2 size={17} />}</button><button className={voiceEngine === 'browser' ? 'active' : ''} onClick={() => void setEngine('browser')}><span className="engine-status browser-dot" /><span><b>Browser voice</b><small>Web Speech API · availability varies by browser</small></span>{voiceEngine === 'browser' && <CheckCircle2 size={17} />}</button></div><p className="settings-help">Wispr Flow does not currently expose an app SDK here; dictation is received as ordinary text from your keyboard.</p></section>
                  {!isParent && <section className="settings-card"><div className="settings-group-heading"><Moon size={18} /><div><b>Resting mode</b><p>A dim, softer screen when you’re feeling unwell.</p></div><button className={`toggle ${sickMode ? 'on' : ''}`} onClick={() => setSickMode(!sickMode)} aria-label="Toggle resting mode"><i /></button></div></section>}
                  <section className="settings-card"><div className="settings-group-heading"><Volume2 size={18} /><div><b>Comfort & accessibility</b><p>Captions and movement, just the way you like.</p></div></div><label className="setting-check"><span><b>Show spoken captions</b><small>Keep Mom’s words visible on screen.</small></span><input type="checkbox" checked={data.voiceSettings.captions} onChange={(event) => void setSetting('captions', event.target.checked)} /></label><label className="setting-check"><span><b>Reduce motion</b><small>Quiet animations across the app.</small></span><input type="checkbox" checked={data.voiceSettings.reduceMotion} onChange={(event) => void setSetting('reduceMotion', event.target.checked)} /></label></section>
                  <section className="settings-card linked-settings"><div className="settings-group-heading"><ShieldCheck size={18} /><div><b>Linked with {isParent ? childName : parentName}</b><p>Invite code <strong>{data.link.invite_code}</strong> · linked with consent.</p></div><span className="linked-pill"><span /> Connected</span></div></section>
                  <section className="settings-card data-delete-card"><div className="settings-group-heading"><ShieldCheck size={18} /><div><b>Delete your data</b><p>Permanently remove this demo account, care plan, and all activity from the local database.</p></div></div><button className="delete-data-button" onClick={() => void deleteDemoData()}>Delete local demo data</button></section>
                  {!isParent && <div className="disclaimer"><Info size={14} /><span>This app reads back what your parent saved. It can’t diagnose, prescribe, or replace a doctor.</span></div>}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <nav className="mobile-nav" aria-label="Mobile navigation">{pages.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => { setPage(id); setError('') }} className={page === id ? 'selected' : ''}><Icon size={20} /><span>{label}</span></button>)}</nav>
      {toast && <motion.div className="toast-message" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}><CheckCircle2 size={17} />{toast}<button onClick={() => setToast('')} aria-label="Dismiss"><X size={14} /></button></motion.div>}
      <div className="screen-reader-status" role="status" aria-live="polite">{reply}</div>
    </div>
  )
}

export default App
