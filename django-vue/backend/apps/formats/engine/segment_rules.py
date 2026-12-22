"""Bounded segment patterns shared by validation and random generation.

Each atom consumes a contiguous range of lengths. No user-supplied expression
is passed to the regex engine, and no generation attempt needs to be retried.
"""
import math
import re
import secrets
import string
import unicodedata
from dataclasses import dataclass


CHARACTERS = {
    'alpha': string.ascii_uppercase + 'ÇĞİÖŞÜ',
    'numeric': string.digits,
    'hex': string.digits + 'ABCDEF',
    'turkish': 'ÇĞİÖŞÜ',
    'space': ' ',
    'special': string.punctuation,
}
RULE_KEYS = frozenset(('char_types', 'custom_chars', 'pattern'))
META = r'\.^$*+?()[]{}|'
REPEAT = re.compile(r'\{([0-9]{1,2})(?:,([0-9]{1,2}))?\}')


def _characters(options):
    selected = options.get('char_types', [])
    custom = options.get('custom_chars', '')
    if not isinstance(custom, str) or len(custom) > 64 or not custom.isprintable() or custom != custom.upper():
        raise ValueError('Özel karakter kümesi en çok 64 yazdırılabilir karakter içermeli, küçük harf içermemelidir.')
    if selected == ['advanced']:
        if custom:
            raise ValueError('Gelişmiş tek başına seçilmelidir.')
        return ''
    choices = {**CHARACTERS, 'custom': custom}
    if (not isinstance(selected, list) or len(selected) > len(choices)
            or not all(isinstance(name, str) and name in choices for name in selected)
            or len(set(selected)) != len(selected)):
        raise ValueError('Geçersiz karakter türü.')
    # Legacy custom + special stored a union. New special selections override punctuation.
    if 'special' in selected and 'custom' not in selected and custom:
        if any(unicodedata.category(char)[0] not in 'PS' for char in custom):
            raise ValueError('Özel karakterler kümesine yalnızca noktalama işaretleri ve simgeler girin.')
        choices['special'] = custom
    if 'custom' in selected and not custom:
        raise ValueError('Özel karakter kümesini doldurun.')
    return ''.join(dict.fromkeys(char for name in selected for char in choices[name]))


@dataclass(frozen=True)
class Atom:
    chars: str
    minimum: int
    maximum: int


class _Pattern:
    def __init__(self, source):
        if (not isinstance(source, str) or len(source) > 200 or not source.isprintable()
                or source != source.upper()):
            raise ValueError('Desen en çok 200 yazdırılabilir karakter içermeli, küçük harf içermemelidir.')
        self.source = source
        self.pos = int(source.startswith('^'))

    def _literal(self, in_class=False):
        char = self.source[self.pos]
        self.pos += 1
        if char == '\\':
            if self.pos == len(self.source) or self.source[self.pos] not in META + '-/':
                raise ValueError('Desendeki kaçış dizisi desteklenmiyor.')
            self.pos += 1
            return self.source[self.pos - 1]
        if char in ('[]' if in_class else META):
            raise ValueError('Desende yalnızca sabit metin, karakter sınıfları ve sınırlı tekrarlar kullanılabilir.')
        return char

    def _class(self):
        self.pos += 1
        if self.source.startswith('^', self.pos):
            raise ValueError('Olumsuz karakter sınıfı desteklenmiyor.')
        chars = []
        while self.pos < len(self.source) and self.source[self.pos] != ']':
            start = self._literal(in_class=True)
            if (self.source.startswith('-', self.pos) and self.pos + 1 < len(self.source)
                    and self.source[self.pos + 1] != ']'):
                self.pos += 1
                end = self._literal(in_class=True)
                if not ('A' <= start <= end <= 'Z' or '0' <= start <= end <= '9'):
                    raise ValueError('Karakter aralığı A-Z veya 0-9 içinde artan yönde olmalıdır.')
                chars.extend(chr(index) for index in range(ord(start), ord(end) + 1))
            else:
                chars.append(start)
        if not chars or self.pos == len(self.source):
            raise ValueError('Karakter sınıfı boş veya eksik.')
        self.pos += 1
        return ''.join(dict.fromkeys(chars))

    def atoms(self, allowed):
        while self.pos < len(self.source):
            if self.pos == len(self.source) - 1 and self.source[self.pos] == '$':
                break
            chars = self._class() if self.source[self.pos] == '[' else self._literal()
            minimum = maximum = 1
            repeat = REPEAT.match(self.source, self.pos)
            if repeat:
                self.pos = repeat.end()
                minimum = int(repeat[1])
                maximum = int(repeat[2] or repeat[1])
                if not minimum <= maximum <= 20:
                    raise ValueError('Desen tekrarı 0–20 aralığında olmalıdır.')
            if allowed:
                chars = ''.join(char for char in chars if char in allowed)
            if not chars and minimum:
                raise ValueError('Desen ve karakter türleri çelişiyor.')
            if chars and maximum:
                yield Atom(chars, minimum, maximum)


class SegmentRules:
    def __init__(self, options, *, random=False):
        advanced = options.get('char_types') == ['advanced']
        source = options.get('pattern', '')
        if advanced:
            self.minimum, self.maximum = (1, 20) if source else ((6, 6) if random else (1, 10))
        elif random:
            self.minimum = self.maximum = options.get('length', 6)
        else:
            self.minimum = options.get('min_length', 1)
            self.maximum = options.get('max_length', 10)
        if (type(self.minimum) is not int or type(self.maximum) is not int
                or not 1 <= self.minimum <= self.maximum <= 20):
            raise ValueError('Uzunluk aralığı 1–20 olmalıdır.')

        self.allowed = _characters(options)
        pattern = _Pattern(source)
        self.atoms = list(pattern.atoms(self.allowed))
        if not source and random:
            alphabet = self.allowed or string.ascii_uppercase + string.digits
            self.atoms = [Atom(alphabet, self.minimum, self.maximum)]
        self.shortest = sum(atom.minimum for atom in self.atoms)
        self.longest = sum(atom.maximum for atom in self.atoms)
        if source and (self.shortest > self.maximum or self.longest < self.minimum):
            raise ValueError('Desen ve uzunluk sınırları çelişiyor.')
        if advanced and source:
            self.minimum = max(self.minimum, self.shortest)
            self.maximum = min(self.maximum, self.longest)
        if not random:
            self._validate_context(options)

    def _validate_context(self, options):
        if self.atoms:
            if not any(atom.chars.strip() and (atom.minimum or self.shortest < self.maximum) for atom in self.atoms):
                raise ValueError('Desen yalnızca boşluk üretebilir.')
        elif self.allowed and not self.allowed.strip():
            raise ValueError('Dinamik alan yalnızca boşluk içeremez.')
        if 'default' in options:
            self.normalize(options['default'])

    def normalize(self, value):
        """Validate the final uppercase value without silently truncating it."""
        if not isinstance(value, (str, int, float)) or (isinstance(value, float) and not math.isfinite(value)):
            raise ValueError('Dinamik alan değeri geçersiz.')
        text = str(value).upper()
        if not text.strip() or not self.minimum <= len(text) <= self.maximum:
            raise ValueError(f'Dinamik alan {self.minimum}–{self.maximum} karakter olmalıdır.')
        if not text.isprintable() or (self.allowed and any(char not in self.allowed for char in text)):
            raise ValueError('Dinamik alan izin verilmeyen bir karakter içeriyor.')
        if self.atoms and not self._matches(text):
            raise ValueError('Dinamik alan desenle eşleşmiyor.')
        return text

    def _matches(self, text):
        # Merge equivalent prefixes instead of backtracking through alternatives.
        offsets = {0}
        for atom in self.atoms:
            following = set() if atom.minimum else offsets.copy()
            for start in offsets:
                for end in range(start + 1, min(start + atom.maximum, len(text)) + 1):
                    if text[end - 1] not in atom.chars:
                        break
                    if end - start >= atom.minimum:
                        following.add(end)
            if not following:
                return False
            offsets = following
        return len(text) in offsets

    def generate(self):
        """Choose an attainable length and leave a feasible suffix at each step."""
        shortest, longest = self.shortest, self.longest
        remaining = self.minimum
        if self.maximum != self.minimum:
            remaining += secrets.randbelow(self.maximum - self.minimum + 1)
        result = []
        for atom in self.atoms:
            shortest -= atom.minimum
            longest -= atom.maximum
            lo = max(atom.minimum, remaining - longest)
            hi = min(atom.maximum, remaining - shortest)
            count = lo if lo == hi else lo + secrets.randbelow(hi - lo + 1)
            result.extend(secrets.choice(atom.chars) for _ in range(count))
            remaining -= count
        return ''.join(result)
