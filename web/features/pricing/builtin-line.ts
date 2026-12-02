/*
 * The assessment service writes one labour line of its own in English for every assessed job and
 * names it with builtin_key "workshop_labor"; every line a person typed carries none. The page
 * picks its own-language name from that key, never from the English words, so a typed line shows
 * exactly as typed. Every page that prints a quote line uses this one function.
 */
export function lineLabel(t:{workshopLabor:string},line:{label:string;builtin_key?:string|null}):string{
 return line.builtin_key==='workshop_labor'?t.workshopLabor:line.label;
}
