from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import secrets

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import connections
from django.test import TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.formats.models import DocumentFormat
from apps.integrations.models import ApiCredential
from .models import Feedback, Invitation, Role, UserRole

User = get_user_model()
INVITES = '/api/v1/invitations/'
REGISTER = '/api/v1/auth/register/'
ROLES = '/api/v1/roles/'


def registration(token):
    return dict(token=token, username='member', first_name='New', last_name='Member',
                password=secrets.token_urlsafe(32))


class AccountTests(TestCase):
    def setUp(self):
        self.staff = User.objects.create_user('staff', is_staff=True)
        self.member = User.objects.create_user('member0')
        self.client = APIClient()
        self.client.force_authenticate(self.staff)
        self.url = f'/api/v1/users/{self.member.pk}/'

    def invite(self, role=Role.OPERATOR):
        response = self.client.post(INVITES, {'email': 'Member@example.org', 'role': role}, format='json')
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response['Cache-Control'], 'no-store')
        return response.data['data']

    def test_roles_and_account_protection(self):
        self.assertEqual(self.client.patch(self.url, {'role': 'admin'}).status_code, 403)
        self.assertEqual(self.client.patch(f'/api/v1/users/{self.staff.pk}/', {'is_active': False}).status_code, 403)
        admin = User.objects.create_superuser('root')
        self.assertEqual(self.client.patch(f'/api/v1/users/{admin.pk}/', {'is_active': False}).status_code, 403)
        response = self.client.patch(self.url, {'role': 'format_manager', 'is_superuser': True})
        self.assertEqual(response.data['data']['role'], 'format_manager')
        self.assertFalse(response.data['data']['is_superuser'])
        self.assertEqual(self.client.get('/api/v1/users/?search=member').data['pagination']['count'], 1)
        self.client.force_authenticate(admin)
        self.assertTrue(self.client.patch(self.url, {'role': 'admin'}).data['data']['is_staff'])
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.client.patch(self.url, {'is_active': False}).status_code, 403)
        self.client.force_authenticate(admin)
        self.assertFalse(self.client.patch(self.url, {'role': 'viewer'}).data['data']['is_staff'])
        self.assertFalse(self.client.patch(self.url, {'is_active': False}).data['data']['is_active'])

    def test_removed_account_retains_history_and_new_invitation_creates_a_distinct_user(self):
        self.member.email = 'Member@example.org'
        self.member.set_password(secrets.token_urlsafe())
        self.member.save()
        UserRole.objects.create(user=self.member, role=Role.OPERATOR)
        feedback = Feedback.objects.create(sender=self.member, kind='request', message='Test')
        fmt = DocumentFormat.objects.create(
            code='DOC', name='Document', status='active', segments_config=[{'type': 'sequence', 'config': {}}],
        )
        document = fmt.get_generator().generate(user=self.member)
        self.assertEqual(self.client.post(INVITES, {'email': self.member.email}).status_code, 400)
        self.assertEqual(self.client.delete(self.url).status_code, 204)
        self.member.refresh_from_db()
        self.assertFalse(self.member.is_active)
        self.assertFalse(self.member.has_usable_password())
        self.assertFalse(UserRole.objects.filter(user=self.member).exists())
        self.assertEqual(self.client.delete(self.url).status_code, 404)
        self.assertEqual(self.client.patch(self.url, {'is_active': True}).status_code, 404)
        self.assertEqual(self.client.get('/api/v1/users/?search=member').data['pagination']['count'], 0)
        self.assertEqual(sum(r['user_count'] for r in self.client.get(ROLES).data['data']['roles']), 0)
        issued = self.invite()
        previous = dict(registration(issued['token']), username=self.member.username)
        self.assertEqual(APIClient().post(REGISTER, previous, format='json').status_code, 400)
        self.assertEqual(APIClient().post(REGISTER, registration(issued['token']), format='json').status_code, 201)
        other = User.objects.get(username='member')
        self.assertNotEqual(other.pk, self.member.pk)
        feedback.refresh_from_db()
        self.assertEqual(feedback.sender_id, self.member.pk)
        self.assertEqual(feedback.sender.username, 'member0')
        document.refresh_from_db()
        self.assertEqual(document.generated_by_id, self.member.pk)
        self.assertEqual(document.generated_by.username, 'member0')
        self.assertEqual(self.client.post(INVITES, {'email': self.member.email}).status_code, 400)

    def test_removal_protects_own_and_privileged_accounts_and_revokes_access(self):
        root = User.objects.create_superuser('root')
        other = User.objects.create_user('other', is_staff=True)
        staff_url = f'/api/v1/users/{self.staff.pk}/'
        invite = self.invite()
        key, _ = ApiCredential.issue(owner=self.staff, name='Test')
        for user in [root, self.staff, other]:
            self.assertEqual(self.client.delete(f'/api/v1/users/{user.pk}/').status_code, 403)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.delete(staff_url).status_code, 403)
        self.client.force_authenticate(root)
        self.assertEqual(self.client.delete(staff_url).status_code, 204)
        key.refresh_from_db()
        self.assertIsNotNone(key.revoked_at)
        self.assertIsNotNone(Invitation.objects.get().revoked_at)
        self.assertEqual(APIClient().post(REGISTER, registration(invite['token']), format='json').status_code, 400)

    def test_web_actions_respect_roles(self):
        for role in Role:
            self.member.is_staff = role == Role.ADMIN
            self.member.save()
            if not self.member.is_staff:
                UserRole.objects.update_or_create(user=self.member, defaults={'role': role})
            self.client.force_authenticate(User.objects.get(pk=self.member.pk))
            self.assertEqual(self.client.get('/api/v1/auth/me/').data['data']['role'], role)
            for url in ('documents/', 'documents/stats/', 'formats/', 'categories/'):
                self.assertEqual(self.client.get('/api/v1/' + url).status_code, 200)
            for url, allowed_response in (('documents/1/status/', 404), ('documents/bulk-status/', 400)):
                response = self.client.patch('/api/v1/' + url, {}, format='json')
                self.assertEqual(response.status_code, 403 if role == Role.VIEWER else allowed_response)
            response = self.client.post('/api/v1/formats/00000000-0000-0000-0000-000000000001/generate/')
            self.assertEqual(response.status_code, 403 if role == Role.VIEWER else 404)
            for url in ('formats/', 'categories/'):
                response = self.client.post('/api/v1/' + url, {}, format='json')
                self.assertEqual(response.status_code, 400 if role in (Role.FORMAT_MANAGER, Role.ADMIN) else 403)
            for url in (INVITES, '/api/v1/users/'):
                self.assertEqual(self.client.get(url).status_code, 200 if role == Role.ADMIN else 403)

    def test_custom_role_applies_permissions_and_cannot_grant_staff(self):
        response = self.client.post(ROLES, {
            'code': 'admin', 'name': 'Arşiv', 'permissions': ['documents.view', 'numbers.status'],
        }, format='json')
        self.assertEqual(response.status_code, 201)
        code = response.data['data']['code']
        self.assertNotEqual(code, 'admin')
        self.assertEqual(self.client.patch(self.url, {'role': code}).status_code, 200)
        member = APIClient()
        member.force_authenticate(self.member)
        self.assertEqual(member.get(ROLES).status_code, 403)
        self.assertEqual(member.get('/api/v1/documents/').status_code, 200)
        self.assertEqual(member.get('/api/v1/documents/stats/').status_code, 403)
        self.assertEqual(member.get('/api/v1/formats/').status_code, 403)
        self.assertEqual(member.patch('/api/v1/documents/1/status/', {'status': 'cancelled'}).status_code, 403)
        self.assertEqual(member.patch('/api/v1/documents/bulk-status/', {'status': 'cancelled'}).status_code, 403)
        self.assertEqual(member.patch('/api/v1/documents/1/status/', {'status': 'used'}).status_code, 404)
        self.assertEqual(member.post('/api/v1/documents/1/cancel/').status_code, 403)

        url = f'{ROLES}{code}/'
        grants = ['formats.view', 'formats.create', 'formats.edit', 'categories.view']
        self.assertEqual(self.client.patch(url, {'permissions': grants}, format='json').status_code, 200)
        self.assertEqual(member.get('/api/v1/documents/').status_code, 403)
        self.assertEqual(member.get('/api/v1/formats/').status_code, 200)
        self.assertEqual(member.post('/api/v1/formats/', {'status': 'active'}).status_code, 403)
        self.assertEqual(member.patch('/api/v1/formats/1/', {'status': 'active'}).status_code, 403)
        self.assertEqual(member.post('/api/v1/formats/', {'status': 'draft'}).status_code, 400)
        self.assertCountEqual(member.get('/api/v1/auth/me/').data['data']['permissions'], grants)

    def test_role_removal_moves_assignments_pending_invites_and_default(self):
        self.assertEqual(self.client.patch(self.url, {'role': Role.OPERATOR}).status_code, 200)
        issued = self.invite()
        roles = self.client.get(ROLES).data['data']['roles']
        operator = next(row for row in roles if row['code'] == 'operator')
        self.assertEqual((operator['user_count'], operator['invite_count']), (1, 1))
        url = ROLES + 'operator/'
        for suffix in ('', '?replacement=admin', '?replacement=operator', '?replacement=unknown'):
            self.assertEqual(self.client.delete(url + suffix).status_code, 400)
        self.assertEqual(self.client.delete(url + '?replacement=viewer').status_code, 204)
        self.assertEqual(self.member.app_role.role, 'viewer')
        self.assertEqual(Invitation.objects.get().role, 'viewer')
        self.assertEqual(self.client.patch(self.url, {'role': 'operator'}).status_code, 400)
        self.assertEqual(APIClient().post(REGISTER, registration(issued['token']), format='json').status_code, 201)
        self.assertEqual(User.objects.get(username='member').app_role.role, 'viewer')
        self.assertEqual(self.client.delete(ROLES + 'viewer/?replacement=format_manager').status_code, 204)
        member = APIClient()
        member.force_authenticate(User.objects.create_user('unassigned'))
        self.assertEqual(member.get('/api/v1/auth/me/').data['data']['role'], 'format_manager')
        self.assertEqual(self.client.delete(ROLES + 'format_manager/').status_code, 400)

    def test_bulk_generation_is_a_separate_grant_with_generation_prerequisites(self):
        catalog = self.client.get(ROLES).data['data']
        grants = {role['code']: role['permissions'] for role in catalog['roles']}
        self.assertIn('numbers.bulk_generate', grants['format_manager'])
        self.assertNotIn('numbers.bulk_generate', grants['operator'])
        self.assertNotIn('numbers.bulk_generate', grants['viewer'])
        url = ROLES + 'operator/'
        self.assertEqual(self.client.patch(url, {
            'permissions': ['formats.view', 'numbers.bulk_generate'],
        }, format='json').status_code, 400)

    def test_reserved_roles_and_invalid_grants_are_rejected(self):
        for name, grants in (('Yönetici', []), ('Yeni', ['users.manage']), ('Rol', ['files.download'])):
            response = self.client.post(ROLES, {'name': name, 'permissions': grants}, format='json')
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.patch(ROLES + 'admin/', {'name': 'Başka'}).status_code, 404)
        self.assertEqual(self.client.delete(ROLES + 'admin/').status_code, 400)
        self.assertEqual(self.client.post(INVITES, {'role': 'unknown', 'email': 'a@example.org'}).status_code, 400)

    def test_invitation_reveal_only_returns_valid_token_to_authorized_admins(self):
        issued = self.invite()
        url = f"{INVITES}{issued['id']}/reveal/"
        self.assertRegex(issued['token'], r'^[\w-]{43}$')
        client = APIClient()
        client.force_authenticate(self.member)
        self.assertEqual(client.post(url).status_code, 403)
        revealed = self.client.post(url)
        self.assertEqual(revealed.status_code, 200)
        self.assertEqual(revealed.data['data']['token'], issued['token'])
        self.assertEqual(revealed['Cache-Control'], 'no-store')
        self.assertEqual(APIClient().post(REGISTER, registration(issued['token']), format='json').status_code, 201)
        self.assertEqual(self.client.post(url).status_code, 400)

    def test_registration_is_single_use_and_email_and_role_are_server_owned(self):
        issued = self.invite()
        self.assertNotEqual(Invitation.objects.get().token_hash, issued['token'])
        listed = self.client.get(INVITES).data['data'][0]
        self.assertNotIn('token', listed)
        self.assertNotIn('token_hash', listed)
        self.assertEqual(self.client.post(INVITES, {'email': 'member@example.org'}).status_code, 400)
        client = APIClient(enforce_csrf_checks=True)
        data = dict(registration(issued['token']), email='other@example.org', is_staff=True, role='admin')
        self.assertEqual(client.post(REGISTER, data, format='json').status_code, 400)
        client.get('/api/v1/auth/csrf/')
        client.credentials(HTTP_X_CSRFTOKEN=client.cookies[settings.CSRF_COOKIE_NAME].value)
        for invalid in ({'password': 'bad'}, {'username': self.member.username}):
            self.assertEqual(client.post(REGISTER, {**data, **invalid}, format='json').status_code, 400)
        self.assertEqual(client.post(REGISTER, data, format='json').status_code, 201)
        user = User.objects.get(username='member')
        self.assertFalse(user.is_staff)
        self.assertEqual(user.app_role.role, Role.OPERATOR)
        self.assertEqual(user.email, 'member@example.org')
        self.assertEqual(client.post(REGISTER, data, format='json').status_code, 400)

    def test_only_superuser_can_issue_admin_invites(self):
        self.client.force_authenticate(User.objects.create_superuser('root'))
        invite = self.invite(Role.ADMIN)
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.client.post(f"{INVITES}{invite['id']}/reveal/").status_code, 403)
        self.assertEqual(self.client.post(f"{INVITES}{invite['id']}/revoke/").status_code, 403)
        response = APIClient().post(REGISTER, registration(invite['token']), format='json')
        self.assertEqual(response.status_code, 201)
        account = User.objects.get(username='member')
        self.assertTrue(account.is_staff)
        self.assertFalse(account.is_superuser)

    def test_demoting_inviter_revokes_pending_links(self):
        invite = self.invite()
        self.client.force_authenticate(User.objects.create_superuser('root'))
        response = self.client.patch(f'/api/v1/users/{self.staff.pk}/', {'role': 'operator'})
        self.assertEqual(response.status_code, 200)
        self.assertIsNotNone(Invitation.objects.get().revoked_at)
        self.assertEqual(APIClient().post(REGISTER, registration(invite['token']), format='json').status_code, 400)

    def test_expired_and_revoked_invites(self):
        self.assertEqual(self.client.post(INVITES, {'email': 'a@example.org', 'role': 'admin'}).status_code, 403)
        first = self.invite()
        Invitation.objects.update(expires_at=timezone.now() - timedelta(hours=1))
        second = self.invite()
        self.assertEqual(self.client.post(f"{INVITES}{second['id']}/revoke/").status_code, 200)
        for invite in (first, second):
            self.assertEqual(self.client.post(f"{INVITES}{invite['id']}/reveal/").status_code, 400)
            self.assertEqual(APIClient().post(REGISTER, registration(invite['token']), format='json').status_code, 400)
        self.assertFalse(User.objects.filter(username='member').exists())


class ConcurrentRegistrationTests(TransactionTestCase):
    def test_only_one_registration_can_claim_a_token(self):
        client = APIClient()
        client.force_authenticate(User.objects.create_user('staff', is_staff=True))
        token = client.post(INVITES, {'email': 'user@example.org'}).data['data']['token']

        def submit(index):
            try:
                data = dict(registration(token), username=f'user{index}')
                return APIClient().post(REGISTER, data, format='json').status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(submit, range(2)))
        self.assertEqual(results.count(201), 1)
        self.assertIn(next(code for code in results if code != 201), [400, 503])
        self.assertEqual(User.objects.filter(email='user@example.org').count(), 1)
