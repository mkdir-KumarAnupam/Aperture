"""Deterministic cross-script and bilingual query expansion for Indian trends."""

from __future__ import annotations

import re

# High-signal Indian domain glossary: maps common regional phrases / entities to
# the English terms actually used across Reddit, English YouTube, and press.
_INDIC_TO_EN_PHRASES: list[tuple[str, str]] = [
    ("भारतीय नौसेना दिवस", "Indian Navy Day"),
    ("भारतीय नौसेना", "Indian Navy"),
    ("नौसेना दिवस", "Navy Day"),
    ("वंदे भारत एक्सप्रेस", "Vande Bharat Express"),
    ("वंदे भारत", "Vande Bharat"),
    ("सुप्रीम कोर्ट", "Supreme Court"),
    ("हाई कोर्ट", "High Court"),
    ("नरेंद्र मोदी", "Narendra Modi"),
    ("राहुल गांधी", "Rahul Gandhi"),
    ("अमित शाह", "Amit Shah"),
    ("योगी आदित्यनाथ", "Yogi Adityanath"),
    ("प्रशांत किशोर", "Prashant Kishor"),
    ("रिंकू सिंह", "Rinku Singh"),
    ("हर्षित राणा", "Harshit Rana"),
    ("विराट कोहली", "Virat Kohli"),
    ("रोहित शर्मा", "Rohit Sharma"),
    ("जसप्रीत बुमराह", "Jasprit Bumrah"),
    ("रविचंद्रन अश्विन", "Ravichandran Ashwin"),
    ("राबर्ट कियोसाकी", "Robert Kiyosaki"),
    ("रॉबर्ट कियोसाकी", "Robert Kiyosaki"),
    ("రాబర్ట్ కియోసాకి", "Robert Kiyosaki"),
    ("వందే భారత్ ఎక్స్ప్రెస్", "Vande Bharat Express"),
    ("వందే భారత్", "Vande Bharat"),
    ("భారత నౌకాదళం", "Indian Navy"),
    ("రాజ్యసభ", "Rajya Sabha"),
    ("राज्यसभा", "Rajya Sabha"),
    ("लोकसभा", "Lok Sabha"),
    ("रिजर्व बैंक", "RBI"),
    ("रेपो रेट", "Repo Rate"),
    ("अंबेडकर नगर", "Ambedkar Nagar"),
    ("उत्तर प्रदेश", "Uttar Pradesh"),
    ("मध्य प्रदेश", "Madhya Pradesh"),
    ("पश्चिम बंगाल", "West Bengal"),
    ("बिहार चुनाव", "Bihar Election"),
    ("महिला आरक्षण", "Women Reservation"),
    ("परिसीमन", "Delimitation"),
    ("कबीर", "Kabir"),
    ("मोदी", "Modi"),
    ("भाजपा", "BJP"),
    ("कांग्रेस", "Congress"),
    ("नौसेना", "Navy"),
    ("चुनाव", "Election"),
    ("किसान", "Farmer"),
    ("रेलवे", "Railway"),
    ("एक्सप्रेस", "Express"),
    ("बजट", "Budget"),
    ("सरकार", "Government"),
    ("सांसद", "Parliament"),
    ("भारत", "India"),
]

_EN_TO_HI_HINTS: list[tuple[str, str]] = [
    ("indian navy day", "भारतीय नौसेना दिवस"),
    ("indian navy", "भारतीय नौसेना"),
    ("vande bharat", "वंदे भारत"),
    ("supreme court", "सुप्रीम कोर्ट"),
    ("repo rate", "रेपो रेट"),
    ("rajya sabha", "राज्यसभा"),
    ("lok sabha", "लोकसभा"),
    ("budget", "बजट"),
    ("election", "चुनाव"),
    ("cricket", "क्रिकेट"),
    ("modi", "मोदी"),
    ("farmer", "किसान"),
]

# Devanagari mapping (U+0900..U+097F)
_DEV_VOWELS: dict[str, str] = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo",
    "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e",
}
_DEV_CONSONANTS: dict[str, str] = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
    "ष": "sh", "स": "s", "ह": "h", "ळ": "l",
    "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f", "य़": "y",
}
_DEV_MATRAS: dict[str, str] = {
    "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
    "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e",
}
_DEV_SIGNS: dict[str, str] = {"ं": "n", "ँ": "n", "ः": "h", "्": ""}

# Telugu mapping (U+0C00..U+0C7F)
_TEL_VOWELS: dict[str, str] = {
    "అ": "a", "ఆ": "aa", "ఇ": "i", "ఈ": "ee", "ఉ": "u", "ఊ": "oo",
    "ఋ": "ri", "ఎ": "e", "ఏ": "e", "ఐ": "ai", "ఒ": "o", "ఓ": "o", "ఔ": "au",
}
_TEL_CONSONANTS: dict[str, str] = {
    "క": "k", "ఖ": "kh", "గ": "g", "ఘ": "gh", "ఙ": "ng",
    "చ": "ch", "ఛ": "chh", "జ": "j", "ఝ": "jh", "ఞ": "ny",
    "ట": "t", "ఠ": "th", "డ": "d", "ఢ": "dh", "ణ": "n",
    "త": "t", "థ": "th", "ద": "d", "ధ": "dh", "న": "n",
    "ప": "p", "ఫ": "ph", "బ": "b", "భ": "bh", "మ": "m",
    "య": "y", "ర": "r", "ల": "l", "వ": "v", "శ": "sh",
    "ష": "sh", "స": "s", "హ": "h", "ళ": "l", "ఱ": "r",
}
_TEL_MATRAS: dict[str, str] = {
    "ా": "a", "ి": "i", "ీ": "i", "ు": "u", "ూ": "u",
    "ృ": "ri", "ె": "e", "ే": "e", "ై": "ai", "ొ": "o", "ో": "o", "ౌ": "au",
}

# Tamil mapping (U+0B80..U+0BFF)
_TAM_VOWELS: dict[str, str] = {
    "அ": "a", "ஆ": "aa", "இ": "i", "ஈ": "ee", "உ": "u", "ஊ": "oo",
    "எ": "e", "ஏ": "e", "ஐ": "ai", "ஒ": "o", "ஓ": "o", "ஔ": "au",
}
_TAM_CONSONANTS: dict[str, str] = {
    "க": "k", "ங": "ng", "ச": "ch", "ஜ": "j", "ஞ": "ny",
    "ட": "t", "ண": "n", "த": "th", "ந": "n", "ன": "n",
    "ப": "p", "ம": "m", "ய": "y", "ர": "r", "ற": "r",
    "ல": "l", "ள": "l", "ழ": "zh", "வ": "v", "ஷ": "sh", "ஸ": "s", "ஹ": "h",
}
_TAM_MATRAS: dict[str, str] = {
    "ா": "a", "ி": "i", "ீ": "i", "ு": "u", "ூ": "u",
    "ெ": "e", "ே": "e", "ை": "ai", "ொ": "o", "ோ": "o", "ௌ": "au",
}

# Bengali mapping (U+0980..U+09FF)
_BEN_VOWELS: dict[str, str] = {
    "অ": "o", "আ": "a", "ই": "i", "ঈ": "ee", "উ": "u", "ঊ": "oo",
    "ঋ": "ri", "এ": "e", "ঐ": "oi", "ও": "o", "ঔ": "ou",
}
_BEN_CONSONANTS: dict[str, str] = {
    "ক": "k", "খ": "kh", "গ": "g", "ঘ": "gh", "ঙ": "ng",
    "চ": "ch", "ছ": "chh", "জ": "j", "ঝ": "jh", "ঞ": "ny",
    "ট": "t", "ঠ": "th", "ড": "d", "ঢ": "dh", "ণ": "n",
    "ত": "t", "থ": "th", "দ": "d", "ধ": "dh", "ন": "n",
    "প": "p", "ফ": "ph", "ব": "b", "ভ": "bh", "ম": "m",
    "য": "j", "র": "r", "ল": "l", "শ": "sh", "ষ": "sh", "স": "s", "হ": "h",
    "ড়": "r", "ঢ়": "rh", "য়": "y",
}
_BEN_MATRAS: dict[str, str] = {
    "া": "a", "ি": "i", "ী": "i", "ু": "u", "ূ": "u",
    "ৃ": "ri", "ে": "e", "ৈ": "oi", "ো": "o", "ৌ": "ou",
}

_VIRAMAS = frozenset({"्", "్", "்", "্"})
_NASALS = frozenset({"ं", "ँ", "ం", "ঁ", "ং"})
_NUKTA = "\u093c"


def _transliterate_indic_word(word: str) -> str:
    """Phonetic transliteration of one Indic-script word into clean ASCII Latin."""
    chars = list(word)
    out: list[str] = []
    i = 0
    n = len(chars)

    while i < n:
        ch = chars[i]
        # Handle nukta composites (e.g. क + ़ -> क़)
        if i + 1 < n and chars[i + 1] == _NUKTA and (ch + _NUKTA) in _DEV_CONSONANTS:
            ch = ch + _NUKTA
            i += 1

        # Special conjunct क्ष / ज्ञ / त्र / श्र
        if ch in ("क", "ज", "त", "श") and i + 2 < n and chars[i + 1] == "्":
            nxt = chars[i + 2]
            conj = None
            if ch == "क" and nxt == "ष":
                conj = "ksh"
            elif ch == "ज" and nxt == "ञ":
                conj = "gy"
            elif ch == "त" and nxt == "र":
                conj = "tr"
            elif ch == "श" and nxt == "र":
                conj = "shr"
            if conj:
                out.append(conj)
                i += 3
                if i < n and chars[i] in _DEV_MATRAS:
                    out.append(_DEV_MATRAS[chars[i]])
                    i += 1
                elif i < n and chars[i] not in _VIRAMAS:
                    out.append("a")
                continue

        vowel = _DEV_VOWELS.get(ch) or _TEL_VOWELS.get(ch) or _TAM_VOWELS.get(ch) or _BEN_VOWELS.get(ch)
        if vowel is not None:
            out.append(vowel)
            i += 1
            continue

        cons = (
            _DEV_CONSONANTS.get(ch)
            or _TEL_CONSONANTS.get(ch)
            or _TAM_CONSONANTS.get(ch)
            or _BEN_CONSONANTS.get(ch)
        )
        if cons is not None:
            out.append(cons)
            nxt = chars[i + 1] if i + 1 < n else ""
            if nxt in _VIRAMAS:
                i += 2
            elif nxt in _DEV_MATRAS or nxt in _TEL_MATRAS or nxt in _TAM_MATRAS or nxt in _BEN_MATRAS:
                matra = (
                    _DEV_MATRAS.get(nxt)
                    or _TEL_MATRAS.get(nxt)
                    or _TAM_MATRAS.get(nxt)
                    or _BEN_MATRAS.get(nxt)
                    or ""
                )
                out.append(matra)
                i += 2
            elif i + 1 == n:
                # Word-final consonant: Telugu keeps inherent 'u'/'a', Devanagari usually drops schwa unless single char
                if ch in _TEL_CONSONANTS and len(word) <= 3:
                    out.append("a")
                elif len(out) == 1:
                    out.append("a")
                i += 1
            else:
                out.append("a")
                i += 1
            continue

        if ch in _NASALS:
            out.append("n")
            i += 1
            continue
        if ch in _DEV_SIGNS:
            out.append(_DEV_SIGNS[ch])
            i += 1
            continue
        if ch in _DEV_MATRAS or ch in _TEL_MATRAS or ch in _TAM_MATRAS or ch in _BEN_MATRAS:
            i += 1
            continue

        if ch.isascii():
            out.append(ch)
        i += 1

    text = "".join(out)
    text = re.sub(r"a{2,}", "a", text)
    return text.strip()


def _has_non_ascii(text: str) -> bool:
    return any(ord(ch) > 127 for ch in text)


def _split_camel_case(text: str) -> str:
    cleaned = text.lstrip("#").replace("_", " ").strip()
    if not cleaned:
        return ""
    spaced = re.sub(
        r"(?<=[a-z0-9])(?=[A-Z])|(?<=[a-z])(?=[0-9])|(?<=[A-Z])(?=[A-Z][a-z])",
        " ",
        cleaned,
    )
    return re.sub(r"\s+", " ", spaced).strip()


def expand_bilingual_queries(query: str, *, max_aliases: int = 4) -> dict:
    """
    Build clean bilingual / cross-script aliases for a trend label.
    Returns:
      {
        "primary": str,
        "latin": str | None,
        "hindi": str | None,
        "aliases": list[str],
        "isNonAscii": bool,
      }
    """
    raw = (query or "").strip()
    if not raw:
        return {"primary": "", "latin": None, "hindi": None, "aliases": [], "isNonAscii": False}

    cleaned = _split_camel_case(raw) or raw.lstrip("#").strip()
    is_non_ascii = _has_non_ascii(cleaned)

    aliases: list[str] = []
    seen_cf: set[str] = {raw.casefold(), cleaned.casefold()}

    def add_alias(cand: str | None) -> None:
        if not cand:
            return
        norm = re.sub(r"\s+", " ", cand).strip()
        if len(norm) < 2 or not any(ch.isalnum() for ch in norm):
            return
        cf = norm.casefold()
        if cf in seen_cf:
            return
        seen_cf.add(cf)
        aliases.append(norm)

    if cleaned.casefold() != raw.lstrip("#").casefold() and not _has_non_ascii(cleaned):
        add_alias(cleaned)

    latin_candidate: str | None = cleaned if not is_non_ascii else None
    hindi_candidate: str | None = cleaned if is_non_ascii else None

    if is_non_ascii:
        # 1) Apply curated phrase glossary first
        phrase_mapped = cleaned
        for src, dst in _INDIC_TO_EN_PHRASES:
            if src in phrase_mapped:
                phrase_mapped = phrase_mapped.replace(src, f" {dst} ")
        phrase_mapped = re.sub(r"\s+", " ", phrase_mapped).strip()

        # Transliterate any remaining Indic tokens word-by-word
        mapped_words: list[str] = []
        for tok in phrase_mapped.split():
            if _has_non_ascii(tok):
                tr = _transliterate_indic_word(tok)
                if tr:
                    mapped_words.append(tr.title() if len(tr) > 2 else tr)
            else:
                mapped_words.append(tok)
        en_phrase = re.sub(r"\s+", " ", " ".join(mapped_words)).strip()

        # 2) Pure phonetic transliteration across the original string (captures alt spellings)
        phonetic_words: list[str] = []
        for tok in cleaned.split():
            if _has_non_ascii(tok):
                tr = _transliterate_indic_word(tok)
                if tr:
                    phonetic_words.append(tr.title() if len(tr) > 2 else tr)
            else:
                phonetic_words.append(tok)
        phonetic_phrase = re.sub(r"\s+", " ", " ".join(phonetic_words)).strip()

        if en_phrase and not _has_non_ascii(en_phrase):
            latin_candidate = en_phrase
            add_alias(en_phrase)
        if phonetic_phrase and not _has_non_ascii(phonetic_phrase):
            if not latin_candidate:
                latin_candidate = phonetic_phrase
            add_alias(phonetic_phrase)
    else:
        lower = cleaned.lower()
        for en_pat, hi_hint in _EN_TO_HI_HINTS:
            if en_pat in lower:
                hindi_candidate = hi_hint
                add_alias(hi_hint)
                break

    return {
        "primary": raw,
        "latin": latin_candidate,
        "hindi": hindi_candidate,
        "aliases": aliases[:max_aliases],
        "isNonAscii": is_non_ascii,
    }
