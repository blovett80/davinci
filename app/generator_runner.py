"""Keep the generator's result pipe private to this process."""
import os
import runpy
import sys


def join_windows_job():
    """Windows closes our non-inheritable job handle even on forced exit."""
    import ctypes as c
    from ctypes import wintypes as w

    class BasicLimits(c.Structure):
        _fields_ = [
            ("process_time", c.c_longlong), ("job_time", c.c_longlong),
            ("flags", w.DWORD), ("min_ws", c.c_size_t), ("max_ws", c.c_size_t),
            ("processes", w.DWORD), ("affinity", c.c_size_t),
            ("priority", w.DWORD), ("scheduling", w.DWORD),
        ]

    class ExtendedLimits(c.Structure):
        _fields_ = [("basic", BasicLimits), ("io", c.c_ulonglong * 6),
                    ("memory", c.c_size_t * 4)]

    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    limits = ExtendedLimits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    job = kernel.CreateJobObjectW(None, None)
    if not job or not kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)):
        raise c.WinError(c.get_last_error())
    if not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        raise c.WinError(c.get_last_error())
    # Keep the handle open until process termination.


if os.name == "nt":
    join_windows_job()

# Python writes to a private, non-inheritable duplicate. Other programs
# inherit the null device for stdout, so their lifetime cannot delay EOF.
result = os.dup(1)
# Reserve this descriptor before running user code. The fork hook must
# work even if the script has exhausted its file descriptor limit.
null_fd = os.open(os.devnull, os.O_WRONLY)
os.dup2(null_fd, 1)
sys.stdout = sys.__stdout__ = os.fdopen(result, "w", encoding="utf-8")
if hasattr(os, "register_at_fork"):
    # A fork without exec keeps even non-inheritable descriptors. Replace
    # only the child's result handle, leaving the parent's stream untouched.
    def discard_child_output():
        os.dup2(null_fd, result, inheritable=False)

    os.register_at_fork(after_in_child=discard_child_output)

sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
