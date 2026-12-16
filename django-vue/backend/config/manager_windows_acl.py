"""Restrict Manager staging and backup directories to the current Windows user."""

import ctypes
from ctypes.wintypes import BOOL, DWORD, HANDLE, LPCWSTR, LPVOID
from pathlib import Path


def restrict_directory(directory: Path) -> None:
    security = ctypes.WinDLL("advapi32", use_last_error=True)
    signatures = {
        "GetTokenInformation": ([HANDLE, ctypes.c_int, LPVOID, DWORD, ctypes.POINTER(DWORD)], BOOL),
        "InitializeAcl": ([LPVOID, DWORD, DWORD], BOOL),
        "AddAccessAllowedAceEx": ([LPVOID, DWORD, DWORD, DWORD, LPVOID], BOOL),
        "SetNamedSecurityInfoW": ([LPCWSTR, ctypes.c_int, DWORD, LPVOID, LPVOID, LPVOID, LPVOID], DWORD),
    }
    for name, (arguments, result) in signatures.items():
        function = getattr(security, name)
        function.argtypes = arguments
        function.restype = result

    # GetCurrentProcessToken() is a query-only pseudo-handle and needs no close.
    token = HANDLE(-4)
    token_user = 1
    size = DWORD()
    security.GetTokenInformation(token, token_user, None, 0, ctypes.byref(size))
    if not size.value:
        raise ctypes.WinError(ctypes.get_last_error())
    user = ctypes.create_string_buffer(size.value)
    if not security.GetTokenInformation(token, token_user, user, size.value, ctypes.byref(size)):
        raise ctypes.WinError(ctypes.get_last_error())
    # TOKEN_USER starts with a SID pointer into the same buffer.
    sid = LPVOID.from_buffer(user)

    # Eight bytes each for the ACL and allow ACE headers, plus SECURITY_MAX_SID_SIZE.
    acl = ctypes.create_string_buffer(8 + 8 + 68)
    acl_revision = 2
    if not security.InitializeAcl(acl, ctypes.sizeof(acl), acl_revision):
        raise ctypes.WinError(ctypes.get_last_error())
    inherit_files_and_directories = 0x03  # OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
    file_all_access = 0x001F01FF
    if not security.AddAccessAllowedAceEx(acl, acl_revision, inherit_files_and_directories, file_all_access, sid):
        raise ctypes.WinError(ctypes.get_last_error())

    file_object = 1  # SE_FILE_OBJECT also covers directories.
    protected_dacl = 0x80000004  # PROTECTED_DACL_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
    error = security.SetNamedSecurityInfoW(str(directory), file_object, protected_dacl, None, None, acl, None)
    if error:
        raise ctypes.WinError(error)
