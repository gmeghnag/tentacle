import { describe, expect, test } from "bun:test";
import { type DesktopDialogChoice, discards } from "../src/desktop-dialog.ts";

// docs/fix/desktop-sheet-dialog.md D4 (T4): which dialog button deletes or discards.

const choice = (label: string, text = ""): DesktopDialogChoice => ({ presses: [label], text });

/** One label per comma. */
const list = (labels: string): string[] => labels.split(",").map((label) => label.trim());

/** Per language: the labels that delete or discard, then the harmless ones. */
const LABELS: Readonly<Record<string, readonly [string, string]>> = {
  English: [
    `Delete, &Delete, DELETE…, Delete 3 Items, Don’t Save, Don't Save, Do&n't Save,
     Discard Changes, Erase, Remove, Move to Trash, Move to Bin, Move to the Recycle Bin,
     Empty Trash, Replace, Overwrite, Revert, Reset, Format, Uninstall, Clear,
     Close without Saving, Quit Without Saving, Yes; delete it`,
    `Don't Delete, Don’t Delete, Do Not Remove, Cancel, Save, Save As…, Keep, Open,
     Deleted Items, Formatting, Clearance, Close`,
  ],
  Italian: [
    `Elimina, Non salvare, Scarta, Cancella, Inizializza, Rimuovi, Sposta nel Cestino,
     Vuota il Cestino, Sostituisci, Sovrascrivi, Ripristina, Formatta, Disinstalla,
     Chiudi senza salvare`,
    "Non eliminare, Annulla, Salva, Registra, Apri, Chiudi",
  ],
  French: [
    `Supprimer, Ne pas enregistrer, Effacer, Retirer, Placer dans la corbeille,
     Vider la corbeille, Remplacer, Écraser, Réinitialiser, Désinstaller,
     Quitter sans enregistrer`,
    "Ne pas supprimer, Annuler, Enregistrer, Ouvrir, Fermer",
  ],
  German: [
    `Löschen, Datei löschen, Nicht sichern, Nicht speichern, Änderungen verwerfen,
     Entfernen, In den Papierkorb legen, Papierkorb entleeren, Ersetzen, Überschreiben,
     Zurücksetzen, Formatieren, Deinstallieren, Ohne Speichern schließen`,
    "Nicht löschen, Datei nicht löschen, Abbrechen, Sichern, Speichern, Öffnen",
  ],
  Spanish: [
    `Eliminar, Borrar, No guardar, Descartar, Quitar, Trasladar a la papelera,
     Vaciar la papelera, Reemplazar, Sobrescribir, Restablecer, Formatear, Desinstalar,
     Cerrar sin guardar`,
    "No eliminar, Cancelar, Guardar, Abrir, Cerrar",
  ],
  Portuguese: [
    `Apagar, Excluir, Eliminar, Não salvar, Não guardar, Descartar, Remover,
     Mover para o Lixo, Esvaziar o Lixo, Substituir, Redefinir, Formatar, Desinstalar,
     Fechar sem salvar`,
    "Não apagar, Cancelar, Salvar, Guardar, Abrir",
  ],
};

describe("discards: the button's own words", () => {
  for (const [language, [yes, no]] of Object.entries(LABELS)) {
    test(`${language}: every destructive label, no harmless one`, () => {
      expect(list(yes).filter((label) => !discards(choice(label)))).toEqual([]);
      expect(list(no).filter((label) => discards(choice(label)))).toEqual([]);
    });
  }
  test("decomposed accents match like composed ones", () => {
    expect(discards(choice("Löschen".normalize("NFD")))).toBe(true);
  });
  test("an unknown language is not asked (OD4)", () => {
    expect(discards(choice("削除", "この書類を削除しますか?"))).toBe(false);
  });
});

describe("discards: a generic yes takes its meaning from the dialog's text", () => {
  const destructive: readonly (readonly [string, string])[] = [
    ["OK", "Are you sure you want to delete “Report”?"],
    ["OK", "The selected items will be permanently deleted."],
    ["Yes", "A file with this name already exists. Do you want to replace it?"],
    ["Yes to All", "Overwrite these files?"],
    ["Continue", "Unsaved changes will be lost."],
    ["Confirm", "Close without saving?"],
    ["Sì", "Vuoi eliminare il documento?"],
    ["Oui", "Voulez-vous supprimer ce fichier ?"],
    ["Ja", "Möchten Sie diese Datei löschen?"],
    ["Aceptar", "¿Desea eliminar este archivo?"],
    ["Sim", "Deseja excluir este arquivo?"],
  ];
  const harmless: readonly (readonly [string, string])[] = [
    ["OK", "The document was printed."],
    ["OK", "The name field is empty."],
    ["OK", "This file format is not supported."],
    ["Yes", "Save changes to Untitled?"],
    ["Cancel", "Are you sure you want to delete “Report”?"],
    ["Continue Editing", "Discard the draft?"],
    ["Save", "You can save your changes, or delete this document immediately."],
  ];
  test("yes under a destructive text", () => {
    expect(destructive.filter(([label, text]) => !discards(choice(label, text)))).toEqual([]);
  });
  test("yes under any other text, and no yes at all", () => {
    expect(harmless.filter(([label, text]) => discards(choice(label, text)))).toEqual([]);
  });
});

describe("discards: «No» to a save question throws the work away", () => {
  test("only when the text speaks of saving", () => {
    expect(discards(choice("No", "Do you want to save changes to Untitled?"))).toBe(true);
    expect(discards(choice("&No", "Salvare le modifiche?"))).toBe(true);
    expect(discards(choice("Nein", "Möchten Sie die Änderungen speichern?"))).toBe(true);
    expect(discards(choice("Não", "Deseja guardar as alterações?"))).toBe(true);
    expect(discards(choice("No", "Send a crash report?"))).toBe(false);
    expect(discards(choice("No", "Delete this file?"))).toBe(false);
  });
});

describe("discards: several buttons, or none readable", () => {
  test("any destructive one is enough", () => {
    expect(discards({ presses: ["Cancel", "Save", "Delete"], text: "" })).toBe(true);
    expect(discards({ presses: ["Cancel", "Open"], text: "" })).toBe(false);
  });
  test("an unreadable choice is treated as destructive", () => {
    expect(discards({ presses: [], text: "" })).toBe(true);
    expect(discards({ presses: ["Save", " "], text: "" })).toBe(true);
    expect(discards({ presses: ["…"], text: "" })).toBe(true);
  });
});
