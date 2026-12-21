from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient


class MaintenanceTests(TestCase):
    endpoint = '/api/v1/settings/maintenance/'
    status_url = '/api/v1/maintenance/'
    notice = {'title': 'Planlı bakım', 'description': 'İlk satır\nİkinci satır'}

    @classmethod
    def setUpTestData(cls):
        cls.admin = get_user_model().objects.create_user('admin', password='secret', is_staff=True)
        cls.member = get_user_model().objects.create_user('member', password='secret')

    def setUp(self):
        self.staff = APIClient()
        self.staff.force_authenticate(self.admin)
        self.client = APIClient(enforce_csrf_checks=True)
        csrf = self.client.get('/api/v1/auth/csrf/').cookies[settings.CSRF_COOKIE_NAME].value
        self.client.credentials(HTTP_X_CSRFTOKEN=csrf)

    def save(self, **changes):
        data = {**self.notice, 'enabled': True, 'version': '', **changes}
        return self.staff.put(self.endpoint, data, format='json')

    def login(self, user):
        return self.client.post('/api/v1/auth/token/', {'username': user.username, 'password': 'secret'})

    def test_maintenance_blocks_new_and_existing_sessions_until_disabled(self):
        self.assertEqual(self.client.get(self.status_url).data, {'enabled': False})
        self.assertEqual(self.login(self.member).status_code, 200)
        saved = self.save()
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(self.client.get(self.status_url).data, {'enabled': True, **self.notice})
        for path in ['auth/me', 'formats', 'documents', 'categories', 'document-statuses', 'saved-lists']:
            response = self.client.get(f'/api/v1/{path}/')
            self.assertEqual(response.status_code, 503, path)
            self.assertEqual(response.data['error']['details']['maintenance'], self.notice)
        for path in ['auth/register', 'auth/token/refresh', 'formats', 'documents/1/cancel']:
            self.assertEqual(self.client.post(f'/api/v1/{path}/').status_code, 503, path)
        self.assertEqual(self.client.post('/api/v1/auth/logout/').status_code, 200)
        denied = self.login(self.member)
        self.assertEqual(denied.status_code, 503)
        self.assertNotIn(settings.AUTH_ACCESS_COOKIE_NAME, denied.cookies)
        self.assertEqual(self.login(self.admin).status_code, 200)
        self.assertEqual(self.client.post('/api/v1/auth/token/refresh/').status_code, 200)
        self.assertEqual(self.client.get('/api/v1/documents/').status_code, 200)
        self.assertEqual(self.client.get(self.endpoint).data, saved.data)
        updated = self.save(version=saved.data['version'], title='  Bakım uzatıldı  ')
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(self.client.get(self.status_url).data['title'], 'Bakım uzatıldı')
        self.assertEqual(self.save(enabled=False, version=saved.data['version']).status_code, 409)
        self.assertEqual(self.save(enabled=False, version=updated.data['version']).status_code, 200)
        self.assertEqual(self.client.get(self.status_url).data, {'enabled': False})
        self.assertEqual(self.login(self.member).status_code, 200)
        self.assertEqual(self.client.get('/api/v1/auth/me/').status_code, 200)

    def test_only_staff_can_read_drafts_or_write_and_stale_edits_fail(self):
        self.assertEqual(self.client.get(self.endpoint).status_code, 401)
        self.assertEqual(self.client.put(self.endpoint, {}).status_code, 401)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get(self.endpoint).status_code, 403)
        self.assertEqual(self.client.put(self.endpoint, {}).status_code, 403)
        for field, limit in [('title', 120), ('description', 2000)]:
            for value in ['   ', 'a' * (limit + 1)]:
                self.assertEqual(self.save(**{field: value}).status_code, 400)
        self.assertEqual(self.save(enabled=False).status_code, 200)
        self.assertEqual(self.save().status_code, 409)
        self.assertEqual(self.client.get(self.status_url).data, {'enabled': False})
        self.assertEqual(self.staff.get(self.endpoint).data['title'], self.notice['title'])
