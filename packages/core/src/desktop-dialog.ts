/**
 * Does a dialog button delete or discard something? (docs/fix/desktop-sheet-dialog.md D4)
 *
 * The OS helper only reports STRUCTURE: which buttons an input would press and
 * the dialog's own text. The words live here, once for macOS and Windows, in six
 * languages. PURE. A language it does not know is not asked (OD4).
 */

/** What one input would press inside a dialog, as the helper read it. */
export interface DesktopDialogChoice {
  /** The buttons' labels. Empty: there is a dialog, but its buttons are unreadable. */
  readonly presses: readonly string[];
  /** The dialog's static text. */
  readonly text: string;
}

/** Any of `words` as whole words: `delete` is in «delete it», not in «deleted». */
const word = (words: readonly string[]): string => `(?<!\\p{L})(?:${words.join("|")})(?!\\p{L})`;

/** A label that STARTS with one of these deletes or discards. */
const DESTRUCTIVE: readonly string[] = [
  // English
  "delete",
  "don't save",
  "dont save",
  "do not save",
  "discard",
  "erase",
  "remove",
  "move to (?:the )?(?:trash|bin|recycle bin)",
  "empty",
  "replace",
  "overwrite",
  "revert",
  "reset",
  "format",
  "uninstall",
  "clear",
  "(?:close|quit|exit) without saving",
  // Italian («annulla» is cancel, «cancella» is delete)
  "elimina",
  "cancella",
  "non salvare",
  "non registrare",
  "scarta",
  "inizializza",
  "rimuovi",
  "sposta nel cestino",
  "s?vuota",
  "sostituisci",
  "sovrascrivi",
  "ripristina",
  "reimposta",
  "formatta",
  "disinstalla",
  "(?:chiudi|esci) senza salvare",
  // French
  "supprimer",
  "effacer",
  "ne pas (?:enregistrer|sauvegarder)",
  "(?:ignorer|abandonner|annuler) les modifications",
  "retirer",
  "enlever",
  "(?:placer|mettre|déplacer) (?:dans|à|vers) la corbeille",
  "vider",
  "remplacer",
  "écraser",
  "réinitialiser",
  "formater",
  "désinstaller",
  "(?:fermer|quitter) sans enregistrer",
  // German (a verb at the END is `GERMAN_LAST`)
  "löschen",
  "nicht (?:sichern|speichern)",
  "verwerfen",
  "entfernen",
  "in den papierkorb",
  "entleeren",
  "ersetzen",
  "überschreiben",
  "zurücksetzen",
  "formatieren",
  "deinstallieren",
  "ohne (?:sichern|speichern)",
  // Spanish and Portuguese
  "eliminar",
  "borrar",
  "suprimir",
  "apagar",
  "excluir",
  "(?:no|não) (?:guardar|salvar|gravar)",
  "descartar",
  "quitar",
  "remover",
  "(?:mover|trasladar) (?:a la papelera|para (?:o lixo|a lixeira))",
  "vaciar",
  "esvaziar",
  "reemplazar",
  "sustituir",
  "sobrescribir",
  "sobreescribir",
  "substituir",
  "sobrescrever",
  "revertir",
  "reverter",
  "restablecer",
  "redefinir",
  "formatear",
  "formatar",
  "desinstalar",
  "limpiar",
  "limpar",
  "(?:cerrar|salir|fechar|sair) (?:sin|sem) (?:guardar|salvar|gravar)",
];
const STARTS = new RegExp(`^(?:${word(DESTRUCTIVE)})`, "u");

/** German puts the verb last: «Datei löschen», «Änderungen verwerfen». */
const GERMAN_LAST = new RegExp(
  `${word([
    "löschen",
    "verwerfen",
    "entfernen",
    "entleeren",
    "leeren",
    "ersetzen",
    "überschreiben",
    "zurücksetzen",
    "formatieren",
    "deinstallieren",
  ])}$`,
  "u",
);
const GERMAN_NOT = new RegExp(word(["nicht", "nie"]), "u");

/** A bare yes, whose meaning is in the dialog's text. */
const YES_WORDS = "ok|okay|yes|sì|si|oui|ja|sí|sim";
const YES = new RegExp(
  `^(?:(?:${YES_WORDS})(?!\\p{L}).*|${[
    "(?:continue|confirm|proceed|accept)",
    "(?:continua|conferma|procedi|prosegui|accetta)",
    "(?:continuer|confirmer|poursuivre|valider|accepter)",
    "(?:fortfahren|weiter|bestätigen|akzeptieren)",
    "(?:continuar|confirmar|seguir|prosseguir|aceptar|aceitar)",
  ].join("|")})$`,
  "u",
);
const YES_PREFIX = new RegExp(`^(?:${YES_WORDS})(?!\\p{L})[^\\p{L}]*`, "u");

/**
 * The same verbs inside a sentence, with their inflections. «empty», «format»
 * and «clear» are left out alone: in a sentence they are mostly not the verb
 * («the field is empty», «unsupported format»).
 */
const IN_TEXT = new RegExp(
  `(?<!\\p{L})(?:${[
    // English
    "delet(?:e|es|ed|ing)(?!\\p{L})",
    "discard",
    "eras(?:e|ed|es|ing)(?!\\p{L})",
    "remov(?:e|ed|es|ing)(?!\\p{L})",
    "(?:move|moved) to (?:the )?(?:trash|bin|recycle bin)",
    "empty (?:the |your )?(?:trash|bin|recycle bin)",
    "replac(?:e|ed|es|ing)(?!\\p{L})",
    "overwrit",
    "revert",
    "reset",
    "(?:re)?format (?:the|this|your) ",
    "uninstall",
    "clear (?:all|the|your) ",
    "without saving",
    "will be lost",
    // Italian
    "elimin",
    "cancell",
    "scart(?:a|are)(?!\\p{L})",
    "inizializz",
    "rimuov",
    "nel cestino",
    "vuotare",
    "svuot",
    "sostitui",
    "sovrascri",
    "ripristin",
    "disinstall",
    "senza salvare",
    "andranno pers[ei]",
    // French
    "supprim",
    "effac",
    "à la corbeille",
    "dans la corbeille",
    "vider",
    "remplac",
    "écras",
    "réinitialis",
    "désinstall",
    "sans enregistrer",
    "seront perdu",
    // German
    "(?:ge)?lösch",
    "verw[eo]rfen",
    "entfern(?:en|t)(?!\\p{L})",
    "papierkorb",
    "ersetz",
    "überschr",
    "zurück(?:ge)?setz",
    "deinstall",
    "ohne (?:zu )?(?:sichern|speichern)",
    "gehen verloren",
    // Spanish and Portuguese
    "borr(?:ar|ad)",
    "suprim",
    "apag(?:ar|ad)",
    "exclu(?:ir|íd)",
    "descart",
    "remover",
    "a la papelera",
    "para (?:o lixo|a lixeira)",
    "reemplaz",
    "substitu",
    "sustitu",
    "sobree?scr",
    "restablec",
    "redefinir",
    "desinstal",
    "(?:sin|sem) (?:guardar|salvar|gravar)",
    "se perderán",
    "serão perdid",
  ].join("|")})`,
  "u",
);

/** «No» throws the work away when the question was about saving. */
const NO = /^(?:no|non|nein|não)$/u;
const SAVING =
  /(?<!\p{L})(?:sav(?:e|ed|ing)(?!\p{L})|salva|registrare|enregistr|sauvegard|speicher|sichern|guarda|gravar)/u;

/** One form for every spelling: case, accents, apostrophes, «…» and «&». */
function normalise(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[‘’ʼ`´]/gu, "'")
    .replace(/…|\.{3}|&/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function labelDiscards(raw: string, text: string): boolean {
  const label = normalise(raw);
  if (label === "") return true;
  const bare = label.replace(YES_PREFIX, "");
  if (STARTS.test(label) || STARTS.test(bare)) return true;
  if (GERMAN_LAST.test(label) && !GERMAN_NOT.test(label)) return true;
  if (YES.test(label)) return IN_TEXT.test(text);
  return NO.test(label) && SAVING.test(text);
}

/**
 * Would this choice delete or discard something? Unreadable counts as yes. A
 * negated label («Don't Delete») never matches: a label must START with the verb.
 */
export function discards(choice: DesktopDialogChoice): boolean {
  if (choice.presses.length === 0) return true;
  const text = normalise(choice.text);
  return choice.presses.some((label) => labelDiscards(label, text));
}
