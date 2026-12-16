from datetime import datetime, timezone
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.integrations.models import ApiCredential
from .models import DocumentFormat


@override_settings(TIME_ZONE='Europe/Istanbul')
class SegmentInputTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user('Ada.S', is_staff=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.options = [{'label': 'Muhasebe', 'code': 'MH'}, {'label': 'İnsan Kaynakları', 'code': 'IK'}]
        self.choice = {'type': 'select', 'config': {'key': 'unit', 'options': self.options}}
        self.fmt = DocumentFormat.objects.create(
            code='EVR', name='Evrak', status='active', segments_config=[
                self.choice, {'type': 'separator'}, {'type': 'user_code'}, {'type': 'sequence'},
            ],
        )
        self.url = f'/api/v1/formats/{self.fmt.pk}/'

    def test_select_required_and_username_authoritative_for_preview_and_batch(self):
        for context in ({}, {'unit': 1}, {'unit': 'Muhasebe'}, {'unit': 'mh'}):
            response = self.client.post(self.url + 'generate/', {'context_data': context}, format='json')
            self.assertEqual(response.status_code, 400)
        self.assertFalse(self.fmt.sequences.exists())
        context = {'unit': 'MH', 'user_code': 'someone_else'}
        preview = self.client.get(self.url + 'preview/', context)
        self.assertEqual(preview.data['data']['preview'], 'MH-Ada.S0001')
        response = self.client.post(self.url + 'generate/', {'context_data': context, 'count': 2}, format='json')
        self.assertEqual([d['document_number'] for d in response.data['data']], ['MH-Ada.S0001', 'MH-Ada.S0002'])
        with self.assertRaises(ValueError):
            self.fmt.get_generator().generate(context_data=context)
        self.assertEqual(self.fmt.sequences.get().current_value, 2)

    def test_options_unique_and_keys_distinct_from_free_text(self):
        for options in ([], self.options * 2, [{'label': ' ', 'code': 'A'}], [{'label': 'A', 'code': 'a/b'}]):
            choice = {'type': 'select', 'config': {'key': 'unit', 'options': options}}
            self.assertEqual(self.client.patch(self.url, {'segments_config': [choice]}, format='json').status_code, 400)
        clash = {'type': 'context', 'config': {'key': 'unit'}}
        for segments in ([clash, self.choice], [self.choice, clash], [self.choice, self.choice], [{'type': 'yearly_sequence'}]):
            self.assertEqual(self.client.patch(self.url, {'segments_config': segments}, format='json').status_code, 400)
        self.assertEqual(self.client.patch(self.url, {'segments_config': self.fmt.segments_config},
                                           format='json').status_code, 200)

    def test_api_describes_choices_and_uses_key_owner(self):
        owner = get_user_model().objects.create_user('api.owner')
        _, token = ApiCredential.issue(owner=owner, name='Test', scopes=['formats:read', 'numbers:generate'])
        client = APIClient()
        client.credentials(HTTP_X_API_KEY=token)
        url = '/api/private/v1/formats/EVR/'
        contract = client.get(url).data['data']['required_context']
        self.assertEqual(contract[0]['options'], self.options)
        self.assertEqual(contract[0]['key'], 'unit')
        context = {'context_data': {'unit': 'IK'}}
        self.assertEqual(client.post(url + 'preview/', {}, format='json').status_code, 400)
        preview = client.post(url + 'preview/', context, format='json')
        self.assertEqual(preview.data['data']['preview'], 'IK-api.owner0001')
        for _ in range(2):
            result = client.post('/api/private/v1/numbers/', {'format_code': 'EVR', **context},
                                 format='json', HTTP_IDEMPOTENCY_KEY='test-key')
            self.assertEqual(result.data['data']['document_number'], 'IK-api.owner0001')
        self.assertEqual(self.fmt.sequences.get().current_value, 1)

    def test_period_validation_and_iso_year_boundary(self):
        for period, valid, invalid in [
            ('yearly', ['YY'], ['MM']), ('monthly', ['YYYY', 'MM'], ['YYYY']),
            ('quarterly', ['YYYY', 'Q'], ['Q']), ('daily', ['YYYYMMDD'], ['YYYYMM']),
            ('weekly', ['IYYYWW'], ['YYYY', 'WW']),
        ]:
            for dates, status in [(invalid, 400), (valid, 200)]:
                segments = [{'type': 'date', 'config': {'format': d}} for d in dates] + [{'type': 'sequence'}]
                response = self.client.patch(self.url, {'sequence_reset_period': period, 'segments_config': segments},
                                             format='json')
                self.assertEqual(response.status_code, status, (period, response.data))
        for date, expected in [('2024-12-30', '2025010001'), ('2025-01-01', '2025010002'), ('2025-01-06', '2025020001')]:
            now = datetime.fromisoformat(date).replace(tzinfo=timezone.utc)
            with patch('django.utils.timezone.now', return_value=now):
                result = self.client.post(self.url + 'generate/', {}, format='json')
                self.assertEqual(result.data['data']['document_number'], expected)
