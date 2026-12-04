# Signal-Breaker SG4 — Data Licensing & Provenance Notice

## Separation of Code and Lexical Data

* **Game Engine, UI & Build Tooling (`src/`, `index.html`, `serve.mjs`, `scripts/`):** Licensed under the **MIT License**.
* **Lexical Datasets & Educational Content (`public/data/*.json`):** Licensed under the **Creative Commons Attribution-ShareAlike 4.0 International License (CC BY-SA 4.0)**.

Keeping game source code decoupled from the static lexical data pack allows the software engine to remain permissively licensed while fulfilling ShareAlike obligations on derived open lexical resources.

---

## Upstream Open-Data Attributions

The 4-pack vocabulary bank (`p0-bridge.json` [650], `p0-core.json` [500], `p1-distinction.json` [600], `p2-polish.json` [400] — 2,150 items total), diagnostic placement bank (`diagnostic.json`, 42 items), British/American spelling variant map (`uk-us-variants.json`), and index files are curated for Singapore Secondary 4 (GCE O-Level English Language Syllabus 1184 / SEC G3 K300) using the following legally usable open-access linguistic sources alongside original exam-aligned authoring:

1. **New General Service List (NGSL 1.2) & New Academic Word List (NAWL 1.2)**
   * Authors: Charles Browne, Brent Culligan, and Joseph Phillips
   * License: **CC BY-SA 4.0**
   * Role: Core baseline filtering (diagnostic Band 1) and academic/expository P0 seed coverage.

2. **CEFR-J Wordlist (Version 1.6)**
   * Authors: Prof. Yukio Tono Laboratory, Tokyo University of Foreign Studies (TUFS)
   * License: Free for research and commercial use with academic citation.
   * Role: CEFR A1–B2 proficiency grading and B2 candidate selection.

3. **Octanove Vocabulary Profile (Version 1.0, C1–C2 Extension)**
   * Author: Octanove Labs
   * License: **CC BY-SA 4.0**
   * Role: C1–C2 proficiency grading beyond CEFR-J.

4. **English Wiktionary & Kaikki.org (`wiktextract`)**
   * Contributors: Wiktionary contributors; extraction tooling by Tatu Ylonen (`kaikki.org`)
   * License: **CC BY-SA 4.0** / GFDL
   * Role: British Received Pronunciation (RP) IPA reference, part-of-speech taxonomy, and inflectional/derivational morphology checks.

5. **Open English WordNet (OEWN)**
   * Contributors: Open English WordNet community (continuing Princeton WordNet)
   * License: **CC BY 4.0**
   * Role: Synonym, antonym, and semantic field verification for POS-locked distractor design.

6. **CC-CEDICT**
   * Contributors: MDBG / CC-CEDICT community
   * License: **CC BY-SA 4.0**
   * Role: Cross-checking concise Simplified Chinese glosses.

7. **British National Corpus (BNC) Frequency Lists**
   * Authors: Leech, Rayson & Wilson (**CC BY-SA 2.0 UK**) / Adam Kilgarriff (**BNC User Licence**)
   * Role: British English corpus frequency weighting.

8. **Original Curated Exam Content (`Original-Curated`)**
   * Original Singapore Sec 4 O-Level contextual cloze sentences, `hint_rationale` explanations, `why_wrong` confusable trap diagnostics, `paraphrase_bridge` mappings, and `usage_note` guidance, released as part of this data pack under **CC BY-SA 4.0**.

---

## Intellectual Property & License Hygiene Compliance

To ensure strict legal cleanliness for public and commercial distribution, this dataset **explicitly excludes**:
* **Oxford 3000™ / Oxford 5000™ / OPAL** (proprietary Oxford University Press copyright & trademarks)
* **Cambridge English Vocabulary Profile (EVP)** (non-commercial / restricted terms of use)
* **Pearson Academic Collocation List (ACL)** (proprietary Pearson PLC dataset)
* **ECDICT proprietary publisher metadata columns** (`collins` star ratings and `oxford` core flags)
* **`ipa-dict` (`en_UK`)** (derived from `ipacards` under GPL v3.0 copyleft)
* **CMU Pronouncing Dictionary** (General American English only; excluded in favour of British RP IPA)
