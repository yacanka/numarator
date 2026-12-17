from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import Role, UserRole
from apps.documents.models import GeneratedDocument
from .models import DocumentFormat, FormatCategory, SavedList


class CatalogTests(TestCase):
    lists = '/api/v1/saved-lists/'
    categories = '/api/v1/categories/'
    options = [{'label': 'Arşiv', 'code': 'AR'}, {'label': 'Teklif', 'code': 'TK'}]

    @classmethod
    def setUpTestData(cls):
        cls.manager = get_user_model().objects.create_user('manager')
        UserRole.objects.create(user=cls.manager, role=Role.FORMAT_MANAGER)
        cls.admin = get_user_model().objects.create_user('other', is_staff=True)

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.manager)

    def new_list(self, **changes):
        payload = {'name': 'İşler', 'options': self.options, **changes}
        return self.client.post(self.lists, payload, format='json')

    def test_lists_are_private_even_from_other_admins(self):
        response = self.new_list(owner=self.admin.pk, revision=58)
        self.assertEqual(response.status_code, 201)
        item = response.data['data']
        self.assertEqual(item['revision'], 1)
        listed = self.client.get(self.lists)
        self.assertEqual(listed.data['data'], [item])
        self.assertIn('no-store', listed['Cache-Control'])
        self.assertNotIn('owner', item)
        self.assertEqual(SavedList.objects.get().owner, self.manager)
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.get(self.lists).data['data'], [])
        url = self.lists + item['id'] + '/'
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.put(url, item, format='json').status_code, 404)
        self.assertEqual(self.client.delete(url, item, format='json').status_code, 404)
        self.assertEqual(self.new_list().status_code, 201)
        self.assertEqual(self.new_list(name=' işler ').status_code, 409)

    def test_saved_lists_require_a_format_write_grant(self):
        self.client.force_authenticate(get_user_model().objects.create_user('viewer'))
        self.assertEqual(self.client.get(self.lists).status_code, 403)
        self.assertEqual(self.new_list().status_code, 403)

    def test_validation_matches_selection_segment_rules(self):
        options = [{'code': str(i), 'label': 'Örnek'} for i in range(101)]
        invalid = [[], options, self.options * 2, ['bad'], [{'code': 'ABC', 'label': ''}],
                   [{'code': 'A', 'label': 'Bad\x00name'}],
                   [{'code': 'abc', 'label': 'Başlık'}], [{'code': 'A', 'label': 'Başlık', 'extra': 1}]]
        for data in invalid:
            with self.subTest(data=data):
                self.assertEqual(self.new_list(options=data).status_code, 400)
        self.assertEqual(self.new_list(name='  ').status_code, 400)
        self.assertEqual(self.new_list(options=options[:100]).status_code, 201)

    def test_overwrite_requires_changed_choices_or_order(self):
        item = self.new_list().data['data']
        url = self.lists + item['id'] + '/'
        unchanged = [{'code': option['code'], 'label': option['label']} for option in self.options]
        response = self.client.put(url, {'options': unchanged, 'revision': 1}, format='json')
        self.assertEqual(response.status_code, 400)
        self.assertEqual(SavedList.objects.get().revision, 1)

    def test_overwrite_and_delete_require_current_revision_and_do_not_change_formats(self):
        item = self.new_list().data['data']
        url = self.lists + item['id'] + '/'
        fmt = DocumentFormat.objects.create(code='DOC', name='Test', segments_config=[
            {'type': 'select', 'config': {'key': 'kind', 'options': item['options']}},
        ])
        self.assertEqual(self.client.put(url, {'options': self.options}, format='json').status_code, 400)
        new = self.client.put(url, {'revision': 1, 'options': self.options[::-1]}, format='json')
        self.assertEqual(new.status_code, 200)
        self.assertEqual(new.data['data']['options'], self.options[::-1])
        self.assertEqual(new.data['data']['revision'], 2)
        self.assertEqual(self.client.put(url, item, format='json').status_code, 409)
        self.assertEqual(self.client.delete(url, item, format='json').status_code, 409)
        self.assertEqual(self.client.delete(url, {'revision': 2}, format='json').status_code, 204)
        self.assertFalse(SavedList.objects.exists())
        fmt.refresh_from_db()
        self.assertEqual(fmt.segments_config[0]['config']['options'], self.options)

    def test_category_edit_and_bulk_transfer_keep_historical_documents(self):
        category = FormatCategory.objects.create(name='İşler', code='IS')
        other = FormatCategory.objects.create(name='Evrak', code='EV')
        fmt = DocumentFormat.objects.create(name='Giden', code='G', category=category)
        for value in (1, 2):
            GeneratedDocument.objects.create(format=fmt, document_number=f'G{value}', sequence_value=value,
                                             generated_at=timezone.now())
        url = self.categories + str(category.pk) + '/'
        row = self.client.patch(url, {'name': 'Yeni', 'revision': 1}, format='json').data['data']
        self.assertEqual((row['revision'], row['format_count'], row['document_count']), (2, 1, 2))
        detail = '/api/v1/documents/' + str(fmt.generated_documents.first().pk) + '/'
        self.assertEqual(self.client.get(detail).data['data']['category_name'], 'Yeni')
        self.assertEqual(self.client.delete(url, {'revision': 2}, format='json').status_code, 409)
        values = {'revision': 2, 'replacement': other.pk, 'expected_format_count': 1, 'expected_document_count': 2}
        for changes, expected in [({'revision': 1}, 409), ({'replacement': category.pk}, 400),
                                  ({'replacement': 9999}, 400), ({'expected_format_count': 0}, 409),
                                  ({'expected_document_count': 1}, 409)]:
            with self.subTest(changes=changes):
                self.assertEqual(self.client.delete(url, {**values, **changes}, format='json').status_code, expected)
                self.assertEqual(self.client.get(detail).data['data']['category_name'], 'Yeni')
        self.assertEqual(self.client.delete(url, values, format='json').status_code, 204)
        self.assertEqual(self.client.get(detail).data['data']['category_name'], 'Evrak')
        self.assertEqual(self.client.get(self.categories).data['data'][0]['document_count'], 2)
        url = self.categories + str(other.pk) + '/'
        deleted = self.client.delete(url, {'revision': 1, 'replacement': None}, format='json')
        self.assertEqual(deleted.status_code, 204)
        self.assertIsNone(self.client.get(detail).data['data']['category_name'])
        self.assertCountEqual(fmt.generated_documents.values_list('document_number', flat=True), ['G1', 'G2'])

    def test_legacy_clients_can_update_and_delete_an_unused_category(self):
        category = FormatCategory.objects.create(name='Eski', code='OLD')
        url = self.categories + str(category.pk) + '/'
        self.assertEqual(self.client.patch(url, {'name': 'Yeni'}, format='json').status_code, 200)
        self.assertEqual(self.client.delete(url).status_code, 204)

    def test_category_dialog_can_submit_an_empty_optional_icon(self):
        response = self.client.post(self.categories, {
            'name': 'Başvuru', 'code': 'BASVURU', 'icon': '', 'color': '#2080f0', 'order': 0,
        }, format='json')
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data['data']['revision'], 1)
