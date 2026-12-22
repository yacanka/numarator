from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.core.models import Role, UserRole


class SegmentFavoriteTests(APITestCase):
    url = '/api/v1/segment-favorites/'

    def setUp(self):
        self.editor = get_user_model().objects.create_user('editor')
        UserRole.objects.create(user=self.editor, role=Role.FORMAT_MANAGER)
        self.client.force_authenticate(self.editor)

    def select(self, kind, favorite, expected=200):
        result = self.client.post(self.url, {'type': kind, 'favorite': favorite}, format='json')
        self.assertEqual(result.status_code, expected)
        if expected == 200:
            self.assertIn('no-store', result['Cache-Control'])
            return result.data['data']

    def test_account_order_and_retries(self):
        self.assertEqual(self.select('date', True), ['date'])
        self.assertEqual(self.select('context', True), ['date', 'context'])
        self.assertEqual(self.select('date', True), ['date', 'context'])
        self.assertEqual(self.select('date', False), ['context'])
        self.assertEqual(self.select('date', False), ['context'])
        self.assertEqual(self.select('date', True), ['context', 'date'])
        self.client.force_authenticate(get_user_model().objects.create_user('admin', is_staff=True))
        self.assertEqual(self.client.get(self.url).data['data'], [])
        self.assertEqual(self.select('context', False), [])
        self.client.force_authenticate(self.editor)
        result = self.client.get(self.url)
        self.assertEqual(result.data['data'], ['context', 'date'])
        self.assertIn('no-store', result['Cache-Control'])

    def test_require_editor_and_registered_type(self):
        self.select('invalid', True, 400)
        self.select('date', 'false', 400)
        self.select('date', 1, 400)
        self.assertEqual(self.client.get(self.url).data['data'], [])
        user = get_user_model().objects.create_user('operator')
        UserRole.objects.create(user=user, role=Role.OPERATOR)
        self.client.force_authenticate(user)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.select('date', True, 403)
