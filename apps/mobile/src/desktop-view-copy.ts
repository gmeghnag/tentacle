/**
 * Every word of «Watch a window» (docs/feat/desktop-live-view-phone.md), in the
 * phone's language: Italian, else English (`chartLang`, the app's one rule). The
 * components hold no product text, and no text is ever matched to decide
 * anything: the model works on codes and only asks here for the words.
 */
import { chartLang } from "./chart-hero.ts";

const EN = {
  entry: "Watch a window",
  entryDetail: "View only · no model",
  openNow: "open now",
  noLink: "Not connected to the computer",
  noHelper: "Not available: the computer needs an up-to-date tentacle with its desktop helper",
  off: "Off on the computer",
  updateHelper: "Update the desktop helper on the computer",
  notHere: "Not available on this computer",

  pickerTitle: "Watch a window",
  reading: "Reading the windows…",
  inFront: "in front",
  opening: "Opening…",
  hiddenCount: (n: number) => `${n} minimised or on another Space`,
  notShownCount: (n: number) => `${n} not shown`,
  emptyTitle: "No window to watch",
  emptyDetail: "Open a window on the computer, then refresh.",
  refresh: "Refresh",
  retry: "Retry",
  close: "Close",
  windowGone: "That window isn't available any more",

  disabledDetail:
    "Turn on desktop.phoneView and desktop.liveVideo in tentacle's config there, then restart its daemon",
  locked: "The computer is locked",
  lockedDetail: "Unlock it, then retry",
  oldDaemon: "Update tentacle on the computer",
  listFailed: "Couldn't read the windows",
  openFailed: "Couldn't open the view",

  viewOnly: "View only",
  left: (time: string) => `View only · ${time} left`,
  live: "Live",
  picture: (app: string) => `The ${app} window, live`,
  extend: "+30 min",
  extendMax: "4 h maximum",
  extendFailed: "Couldn't add time",
  agentHere: "tentacle is working in this window",
  agentStop: "Stop tentacle",

  connecting: "Connecting…",
  lockedLive: "The computer is locked. The picture returns when it is unlocked",
  hidden: "This window isn't on the screen now: it may be closed, minimised or on another Space",
  cantSee: "Can't see the computer now",
  relayLimit: "relay limit reached",
  windowClosed: "The window was closed on the computer",
  stopped: "Stopped on the computer",
  expired: "Time is up",
  lostConnection: "The view ended: the connection was lost",
  idle: "The view ended: nothing was shown for 2 min",
  superseded: (device: string) => `Now open on ${device}`,
  anotherPhone: "another phone",
  ended: "The view ended",
  windows: "Windows",
  reopen: "Reopen",
};

/** The same keys in every language (the compiler holds it). */
export type DesktopViewWords = typeof EN;

const IT: DesktopViewWords = {
  entry: "Guarda una finestra",
  entryDetail: "Solo visione · nessun modello",
  openNow: "aperta ora",
  noLink: "Non collegato al computer",
  noHelper:
    "Non disponibile: sul computer serve un tentacle aggiornato con il suo componente desktop",
  off: "Spenta sul computer",
  updateHelper: "Aggiorna il componente desktop sul computer",
  notHere: "Non disponibile su questo computer",

  pickerTitle: "Guarda una finestra",
  reading: "Leggo le finestre…",
  inFront: "in primo piano",
  opening: "Apro…",
  hiddenCount: (n) => `${n} ridotte a icona o su un altro Space`,
  notShownCount: (n) => `${n} non mostrate`,
  emptyTitle: "Nessuna finestra da guardare",
  emptyDetail: "Apri una finestra sul computer, poi aggiorna.",
  refresh: "Aggiorna",
  retry: "Riprova",
  close: "Chiudi",
  windowGone: "Quella finestra non è più disponibile",

  disabledDetail:
    "Attiva desktop.phoneView e desktop.liveVideo nella configurazione di tentacle sul computer, poi riavvia il suo daemon",
  locked: "Il computer è bloccato",
  lockedDetail: "Sbloccalo, poi riprova",
  oldDaemon: "Aggiorna tentacle sul computer",
  listFailed: "Non riesco a leggere le finestre",
  openFailed: "Non riesco ad aprire la finestra",

  viewOnly: "Solo visione",
  left: (time) => `Solo visione · ancora ${time}`,
  live: "In diretta",
  picture: (app) => `La finestra di ${app}, in diretta`,
  extend: "+30 min",
  extendMax: "Massimo 4 ore",
  extendFailed: "Non riesco ad aggiungere tempo",
  agentHere: "tentacle sta lavorando in questa finestra",
  agentStop: "Ferma tentacle",

  connecting: "Mi collego…",
  lockedLive: "Il computer è bloccato. L'immagine torna quando viene sbloccato",
  hidden:
    "Questa finestra ora non è sullo schermo: può essere chiusa, ridotta a icona o su un altro Space",
  cantSee: "Ora non riesco a vedere il computer",
  relayLimit: "limite del relay raggiunto",
  windowClosed: "La finestra è stata chiusa sul computer",
  stopped: "Fermata sul computer",
  expired: "Tempo scaduto",
  lostConnection: "Visione terminata: connessione persa",
  idle: "Visione terminata: niente mostrato per 2 minuti",
  superseded: (device) => `Ora aperta su ${device}`,
  anotherPhone: "un altro telefono",
  ended: "Visione terminata",
  windows: "Finestre",
  reopen: "Riapri",
};

export const DESKTOP_VIEW_WORDS = { en: EN, it: IT } as const;

export function desktopViewWords(locale: string): DesktopViewWords {
  return DESKTOP_VIEW_WORDS[chartLang(locale)];
}
