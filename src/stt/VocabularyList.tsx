import { useState, useSyncExternalStore, type FormEvent } from "react";
import { useT } from "../i18n";
import { Plus, X } from "../icons";
import { IconButton } from "../ui";
import {
  MAX_VOCABULARY,
  MAX_VOCABULARY_LINE,
  setVocabulary,
  subscribeChosenModel,
  vocabulary,
} from "./stt-preferences";
import {
  addVocabulary,
  parseVocabulary,
  vocabularyLine,
  type VocabularyEntry,
} from "./vocabulary-entries";

const save = (entries: VocabularyEntry[]) =>
  setVocabulary(entries.map(vocabularyLine).join("\n"));

export default function VocabularyList() {
  const { t } = useT();
  const entries = parseVocabulary(
    useSyncExternalStore(subscribeChosenModel, vocabulary),
  );
  const [term, setTerm] = useState("");
  const [heard, setHeard] = useState("");

  const added = addVocabulary(entries, term, heard, {
    entries: MAX_VOCABULARY,
    line: MAX_VOCABULARY_LINE,
  });

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!added) return;
    save(added);
    setTerm("");
    setHeard("");
  };

  return (
    <>
      <form className="speech-vocabulary-add" onSubmit={add}>
        <input
          type="text"
          aria-label={t("Word or phrase")}
          placeholder={t("Word or phrase, e.g. Tauri")}
          value={term}
          maxLength={MAX_VOCABULARY_LINE}
          onChange={(event) => setTerm(event.target.value)}
        />
        <input
          type="text"
          aria-label={t("Misheard as, separated by commas")}
          placeholder={t("Misheard as, e.g. tory, tałri")}
          value={heard}
          maxLength={MAX_VOCABULARY_LINE}
          onChange={(event) => setHeard(event.target.value)}
        />
        <button type="submit" className="button" disabled={!added}>
          <Plus size={14} aria-hidden="true" />
          {t("Add")}
        </button>
      </form>
      {entries.length === 0 ? (
        <p className="speech-vocabulary-empty">
          {t(
            "Add names and terms dictation should spell your way, and how it tends to mishear them.",
          )}
        </p>
      ) : (
        <ul className="speech-vocabulary-list">
          {entries.map((entry, index) => (
            <li
              key={`${index}:${entry.term}`}
              className="speech-vocabulary-entry"
              data-unused={index >= MAX_VOCABULARY || undefined}
            >
              <span className="speech-vocabulary-term">{entry.term}</span>
              <span className="speech-vocabulary-heard">
                {entry.heard.map((alias, aliasIndex) => (
                  <span key={`${aliasIndex}:${alias}`} className="speech-chip">
                    {alias}
                  </span>
                ))}
              </span>
              <IconButton
                title={t("Remove {name}", { name: entry.term })}
                onClick={() => save(entries.filter((_, i) => i !== index))}
              >
                <X size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {entries.length > MAX_VOCABULARY && (
        <p className="speech-vocabulary-note">
          {t("Only the first {max} entries are used.", { max: MAX_VOCABULARY })}
        </p>
      )}
    </>
  );
}
