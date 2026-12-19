import type { Dictionary } from "./dictionaries/en";
import { en } from "./dictionaries/en";
import { es } from "./dictionaries/es";
import { ptBR } from "./dictionaries/pt-BR";
import type { Locale } from "./config";

const dictionaries: Readonly<Record<Locale, Dictionary>> = { en, es, "pt-BR": ptBR };

export function getDictionary(locale: Locale): Dictionary {
  return dictionaries[locale];
}

export type { Dictionary };