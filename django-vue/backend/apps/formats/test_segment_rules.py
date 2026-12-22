"""Segment rules are enforced even when the caller bypasses the Vue inputs."""
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, override_settings
from rest_framework.test import APITestCase

from apps.integrations.models import ApiCredential
from .engine.segments import ContextSegment, RandomSegment, SegmentConfig
from .models import DocumentFormat
from .serializers import SegmentConfigSerializer


def field(**options):
    return ContextSegment(SegmentConfig(key='unit', **options))


class SegmentRuleTests(SimpleTestCase):
    def test_dynamic_value_and_default_use_the_same_rules(self):
        segment = field(min_length=2, max_length=3, char_types=['alpha', 'turkish', 'numeric', 'custom'],
                        custom_chars='-_', default='iç', pattern='^[A-ZÇ]{1,2}[-_0-9]{0,1}$')
        self.assertEqual(segment.generate({}), 'IÇ')
        self.assertEqual(segment.generate({'context_data': {'unit': 'çb-'}}), 'ÇB-')
        for value in ['A', 'ABA', 'A@', 'A2Z', 'AB12', 'Ç\n', None, []]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                segment.generate({'context_data': {'unit': value}})

    def test_legacy_values_are_still_truncated_and_new_values_count_code_points(self):
        data = {'context_data': {'unit': 'aşb'}}
        self.assertEqual(field(max_length=2).generate(data), 'AŞ')
        new = field(max_length=2, char_types=[])
        self.assertEqual(new.generate({'context_data': {'unit': 'a🙂'}}), 'A🙂')
        with self.assertRaises(ValueError):
            new.generate(data)
        with self.assertRaises(ValueError):
            new.generate({})
        with self.assertRaises(ValueError):
            field(min_length=1, default=float('inf'))
        self.assertRegex(RandomSegment(SegmentConfig(char_type='hex')).preview(), '^[0-9A-F]{6}$')

    def test_overlapping_repeats_accept_any_valid_split(self):
        segment = field(pattern='A{0,2}[AB]{1,2}B{1,2}')
        for value in ('AB', 'AAB', 'BB', 'AAABBB'):
            self.assertEqual(segment.generate({'context_data': {'unit': value}}), value)
        with self.assertRaises(ValueError):
            segment.generate({'context_data': {'unit': 'BA'}})

    def test_generation_uses_only_feasible_repeats_and_character_intersections(self):
        examples = [
            ({'length': 7, 'char_types': [], 'pattern': 'PRJ-[0-9]{3}'}, r'^PRJ-[0-9]{3}$'),
            ({'length': 5, 'char_types': ['hex', 'numeric'], 'pattern': '[A-Z]{2,4}[0-9]{2,4}'}, r'^[A-F]{2,3}[0-9]{2,3}$'),
            ({'length': 2, 'char_types': ['numeric'], 'pattern': 'A{0,1}1{2}'}, '^11$'),
            ({'length': 2, 'char_types': ['custom'], 'custom_chars': '.+', 'pattern': r'\.\+'}, r'^\.\+$'),
            ({'length': 20, 'char_types': []}, '^[A-Z0-9]{20}$'),
            ({'length': 3, 'char_types': ['special', 'space', 'turkish'], 'pattern': '[ŞÖ] !'}, '^[ŞÖ] !$'),
        ]
        for options, expected in examples:
            with self.subTest(options=options):
                segment = RandomSegment(SegmentConfig(**options))
                for _ in range(12):
                    value = segment.preview()
                    self.assertEqual(len(value), options['length'])
                    self.assertRegex(value, expected)

    def test_invalid_rules_are_rejected_before_persistence(self):
        invalid_patterns = [None, 'a', 'A' * 201, 'A+', '(A|B)', '(?=A)', r'\d', r'\1', 'A{1,}', 'A{0}',
                            'A{2,1}', 'A{21}', 'A{2}{2}', '[A', '[]', '[^A]', '[Z-A]', '[1-A]', '^$', 'A$B',
                            '^A\\', '[[]', 'A\n', 'A{3}B{20}']
        invalid = [{'pattern': pattern} for pattern in invalid_patterns] + [
            {'min_length': 0}, {'min_length': True}, {'min_length': 7, 'max_length': 6},
            {'min_length': 1, 'max_length': 21}, {'char_types': ['custom']},
            {'char_types': ['custom'], 'custom_chars': 'A' * 65}, {'custom_chars': 'a'},
            {'char_types': None}, {'char_types': [{}]}, {'char_types': ['alpha', 'alpha']},
            {'char_types': ['alpha'], 'pattern': '[0-9]'}, {'char_types': ['space']},
            {'min_length': 2, 'default': 'X'}, {'char_types': ['numeric'], 'default': 'A'},
            {'pattern': 'ABC', 'default': 'BBC'}, {'char_types': [], 'default': None},
            {'pattern': ' {2}A{0,1}', 'max_length': 2},
        ]
        for options in invalid:
            with self.subTest(options=options):
                serializer = SegmentConfigSerializer(data={'type': 'context', 'config': {'key': 'unit', **options}})
                self.assertFalse(serializer.is_valid())
        with self.assertRaises(ValueError):
            RandomSegment(SegmentConfig(length=3, pattern='A{2}'))


@override_settings(CACHES={'default': {'BACKEND': 'django.core.cache.backends.locmem.LocMemCache'}})
class SegmentRuleApiTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user('format-author', is_staff=True)
        self.fmt = DocumentFormat.objects.create(
            code='RULE', name='Rule', status='active', created_by=self.user,
            segments_config=[
                {'type': 'context', 'config': {'key': 'unit', 'default': 'AB', 'min_length': 2}},
                {'type': 'context', 'config': {'key': 'unit', 'default': 'AB', 'pattern': '[A-Z]{2}'}},
                {'type': 'random', 'config': {'length': 2, 'pattern': 'X[0-9]'}},
                {'type': 'sequence', 'config': {'padding': 2}},
            ],
        )

    def test_repeated_keys_checked_in_preview_and_bulk_without_consuming_numbers(self):
        self.client.force_authenticate(self.user)
        base = f'/api/v1/formats/{self.fmt.pk}/'
        preview = self.client.get(base + 'preview/', {'unit': 'A1'})
        self.assertEqual(preview.status_code, 422)
        bad = self.client.post(base + 'generate/', {'count': 2, 'context_data': {'unit': 'A1'}}, format='json')
        self.assertEqual(bad.status_code, 422)
        self.assertFalse(self.fmt.sequences.exists())
        self.assertFalse(self.fmt.generated_documents.exists())
        good = self.client.post(base + 'generate/', {'count': 2}, format='json')
        self.assertEqual(good.status_code, 200)
        for i, doc in enumerate(good.data['data'], 1):
            self.assertRegex(doc['document_number'], f'^ABABX[0-9]0{i}$')

    def test_integration_rejects_bad_input_and_can_retry_after_correction(self):
        _, token = ApiCredential.issue(owner=self.user, name='test', scopes=['numbers:generate', 'formats:read'])
        headers = {'HTTP_X_API_KEY': token}
        payload = {'context_data': {'unit': 'A1'}}
        response = self.client.post('/api/private/v1/formats/RULE/preview/', payload, format='json', **headers)
        self.assertEqual(response.status_code, 422)
        headers['HTTP_IDEMPOTENCY_KEY'] = 'rules'
        payload['format_code'] = 'RULE'
        response = self.client.post('/api/private/v1/numbers/', payload, format='json', **headers)
        self.assertEqual(response.status_code, 422)
        self.assertFalse(self.fmt.sequences.exists())
        payload['context_data']['unit'] = 'xy'
        response = self.client.post('/api/private/v1/numbers/', payload, format='json', **headers)
        self.assertEqual(response.status_code, 201)
        self.assertRegex(self.fmt.generated_documents.get().document_number, '^XYXYX[0-9]01$')
