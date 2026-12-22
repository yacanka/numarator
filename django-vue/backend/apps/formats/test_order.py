from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import DocumentFormat, FormatFavorite


class FormatOrderTests(APITestCase):
    url = '/api/v1/formats/'

    def setUp(self):
        self.admin = get_user_model().objects.create_user('admin', is_staff=True)
        self.client.force_authenticate(self.admin)
        self.items = [DocumentFormat.objects.create(code=code, name=code, status='active', display_order=index)
                      for index, code in enumerate(('A', 'B', 'C'), start=1)]

    def ids(self, **params):
        response = self.client.get(self.url, params)
        self.assertEqual(response.status_code, 200)
        return [str(entry['id']) for entry in response.data['data']]

    def reorder(self, old, new):
        return self.client.post(self.url + 'reorder/', {'expected_ids': old, 'ids': new}, format='json')

    def test_global_order_favorites_paging_and_append(self):
        original = self.ids(compact=1)
        self.assertEqual(original, [str(item.pk) for item in self.items])
        new = original[::-1]
        self.assertEqual(self.reorder(original, new).status_code, 204)
        self.assertEqual(self.ids(), new)
        self.assertEqual(self.ids(production=1), new)
        FormatFavorite.objects.create(owner=self.admin, format=self.items[0])
        FormatFavorite.objects.create(owner=self.admin, format=self.items[1])
        self.assertEqual(self.ids(production=1, page_size=2), [original[1], original[0]])
        self.assertEqual(self.ids(compact=1, page=2, page_size=2), new[2:])
        FormatFavorite.objects.filter(owner=self.admin).delete()
        self.assertEqual(self.ids(production=1), new)
        added = DocumentFormat.objects.create(code='D', name='D')
        self.assertEqual(self.ids(), [*new, str(added.pk)])
        self.assertEqual(self.ids(production=1), new)

    def test_conflicts_and_permissions_leave_order_unchanged(self):
        old = self.ids()
        self.assertEqual(self.reorder(old, [old[0]] * 3).status_code, 400)
        self.assertEqual(self.reorder(old, old[:-1]).status_code, 400)
        self.assertEqual(self.reorder(old[::-1], old).status_code, 409)
        self.assertEqual(self.ids(), old)
        self.client.force_authenticate(get_user_model().objects.create_user('viewer'))
        self.assertEqual(self.reorder(old, old[::-1]).status_code, 403)

    def test_reorder_uses_the_entire_catalog_before_pagination_and_filtering(self):
        DocumentFormat.objects.bulk_create([
            DocumentFormat(code=f'FMT{i}', name=f'Format {i}', status='active') for i in range(100)
        ])
        before = self.ids(page_size=100) + self.ids(page_size=100, page=2)
        self.assertEqual(len(before), 103)
        after = [before[-1], *before[:-1]]
        self.assertEqual(self.reorder(before, after).status_code, 204)
        self.assertEqual(self.ids(page_size=1, production=1), after[:1])
        self.assertEqual(self.ids(page_size=100, page=2), after[100:])
        self.assertEqual(self.ids(search='FMT', page_size=1), after[:1])
        self.assertEqual(self.reorder(before, before[::-1]).status_code, 409)
