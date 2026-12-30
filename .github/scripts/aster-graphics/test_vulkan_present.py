"""Compile the actual Aster Vision present hook and shared frame functions against a fake driver.

Read-only source; no Vulkan device, game, loader registration, or injected code. The
fake driver verifies forwarding and return/status handling, not real GPU behavior.
Run: python -B -m unittest discover -s .github/scripts/aster-graphics -v
"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(os.environ.get("ASTER_GRAPHICS_SOURCE", Path(__file__).resolve().parents[3] / "src-tauri/in-game"))

STUB = r'''
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#ifndef _WIN32
#define __stdcall
#endif
#include "vulkan_layer.h"
typedef int32_t LONG;
typedef struct { int64_t QuadPart; } LARGE_INTEGER;
typedef struct { LONG width, height, frames, turn, state, reason, aster; int64_t last; } Block;
static int clock_tick, permission_count;
static LONG InterlockedExchange(LONG *p, LONG v) { LONG old=*p; *p=v; return old; }
static int64_t InterlockedExchange64(int64_t *p, int64_t v) { int64_t old=*p; *p=v; return old; }
static LONG InterlockedIncrement(LONG *p) { return ++*p; }
static int QueryPerformanceCounter(LARGE_INTEGER *p) { p->QuadPart=++clock_tick; return 1; }
static int AllowSetForegroundWindow(LONG id) { (void)id; permission_count++; return 1; }
enum { STATE_FRAMES=2, REASON_NONE=0, REASON_FORMAT=7, LINE=0 };
static Block state, *block=&state;
static int alive=1, lock_ok=1, wanted=0, calls=0, costs=0, drawn=0, wants=0;
static VkSemaphore drawn_wait=0;
static VkResult driver_rc=0, driver_result=0;
static VkSurfaceKHR game=1;
static int held, holding;
typedef struct { int can_draw; PFN_vkQueuePresentKHR present; } Device;
typedef struct { VkSwapchainKHR handle; VkSurfaceKHR surface; VkExtent2D size; int drawable; } Chain;
static Chain chain={123,1,{1920,1080},1};
static VkSemaphore original_wait=99;
static VkSwapchainKHR swap=123;
static uint32_t image=0;
static VkResult per_result=0;
static int extension_data=17;
static VkPresentInfoKHR original_info;
static uint32_t driver_wait_count;
static VkSemaphore driver_wait;
static int forwarded_shape_ok, driver_saw_turn, mutate_chain;
static VkResult VKAPI present(VkQueue queue, const VkPresentInfoKHR *how) {
    (void)queue; calls++; driver_saw_turn=(state.turn==2);
    if (how) {
        driver_wait_count=how->waitSemaphoreCount;
        driver_wait=how->waitSemaphoreCount?how->pWaitSemaphores[0]:0;
        forwarded_shape_ok=how->sType==original_info.sType && how->pNext==original_info.pNext
            && how->swapchainCount==original_info.swapchainCount && how->pSwapchains==original_info.pSwapchains
            && how->pImageIndices==original_info.pImageIndices && how->pResults==original_info.pResults;
        if(how->pResults) *how->pResults=driver_result;
    }
    if(mutate_chain) { chain.size.width=1; chain.size.height=2; chain.drawable=0; }
    return driver_rc;
}
static Device device={1,present};
static Device *device_of(VkQueue q) { return q?&device:NULL; }
static Chain *chain_of(Device *d,VkSwapchainKHR s) { (void)d; return s==chain.handle?&chain:NULL; }
static int block_alive(const Block *b) { (void)b; return alive; }
static int64_t block_now(void) { return ++clock_tick; }
static int TryAcquireSRWLockExclusive(int *p) { (void)p;return lock_ok; }
static void ReleaseSRWLockExclusive(int *p) { (void)p; }
static int picture_take(Block *b,int l,int *h) { (void)b;(void)l;(void)h;return wanted; }
static VkSemaphore draw(Device*d,Chain*c,VkQueue q,const VkPresentInfoKHR*h) { (void)d;(void)c;(void)q;(void)h; return drawn_wait; }
static void block_cost(Block*b,int64_t since,int want,int did) { (void)b;(void)since;costs++;wants=want;drawn=did; }
'''

TESTS = r'''
#define QA_SUBOPTIMAL 1000001003
#define QA_OUT_OF_DATE (-1000001004)
#define QA_SURFACE_LOST (-1000000000)
#define CHECK(x) do { if(!(x)) { fprintf(stderr,"FAIL %s:%d: %s\n",__func__,__LINE__,#x);return 1; } } while(0)
static void setup(VkResult rc,VkResult per,int use_results) {
    memset(&state,0,sizeof(state));state.aster=11;state.turn=1; permission_count=calls=costs=drawn=wants=clock_tick=0;
    driver_rc=rc;driver_result=per;per_result=1234;forwarded_shape_ok=driver_saw_turn=0;driver_wait=0;driver_wait_count=0;
    alive=lock_ok=chain.drawable=device.can_draw=1;chain.surface=game;chain.size.width=1920;chain.size.height=1080;wanted=mutate_chain=0;drawn_wait=0;
    memset(&original_info,0,sizeof(original_info));original_info.sType=1000001001;original_info.pNext=&extension_data;
    original_info.waitSemaphoreCount=1;original_info.pWaitSemaphores=&original_wait;original_info.swapchainCount=1;
    original_info.pSwapchains=&swap;original_info.pImageIndices=&image;original_info.pResults=use_results?&per_result:NULL;
}
static int forward_ok(VkResult rc,VkSemaphore wait,int turn) {
    CHECK(calls==1);CHECK(forwarded_shape_ok);CHECK(driver_wait_count==1);CHECK(driver_wait==wait);
    CHECK(original_info.waitSemaphoreCount==1 && original_info.pWaitSemaphores==&original_wait);
    if(original_info.pResults) CHECK(per_result==driver_result);
    CHECK(driver_saw_turn==turn);CHECK(permission_count==turn);(void)rc;return 0;
}
static int test_rejected(void) {
    const VkResult rejected[]={QA_OUT_OF_DATE,QA_SURFACE_LOST,VK_ERROR_DEVICE_LOST,VK_ERROR_OUT_OF_HOST_MEMORY};
    for(size_t n=0;n<sizeof(rejected)/sizeof(rejected[0]);n++) {
        setup(rejected[n],rejected[n],1);
        CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==rejected[n]);
        CHECK(!forward_ok(rejected[n],original_wait,1));
        CHECK(state.frames==0 && state.last==0 && state.state!=STATE_FRAMES);
    }return 0;
}
static int test_accepted(void) {
    const VkResult accepted[]={VK_SUCCESS,QA_SUBOPTIMAL};
    for(size_t n=0;n<sizeof(accepted)/sizeof(accepted[0]);n++) for(int results=0;results<2;results++) {
        setup(accepted[n],accepted[n],results);
        CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==accepted[n]);
        CHECK(!forward_ok(accepted[n],original_wait,1));
        CHECK(state.frames==1 && state.last>0 && state.state==STATE_FRAMES);
        CHECK(state.width==1920 && state.height==1080);
    }return 0;
}
static int test_per_result(void) {
    setup(VK_SUCCESS,QA_OUT_OF_DATE,1);
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,1));CHECK(state.frames==0);
    setup(QA_OUT_OF_DATE,VK_SUCCESS,1);
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==QA_OUT_OF_DATE);
    CHECK(!forward_ok(QA_OUT_OF_DATE,original_wait,1));CHECK(state.frames==0);
    return 0;
}
static int test_overlay_accepted(void) {
    setup(QA_SUBOPTIMAL,QA_SUBOPTIMAL,1);wanted=1;drawn_wait=777;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==QA_SUBOPTIMAL);
    CHECK(!forward_ok(QA_SUBOPTIMAL,drawn_wait,1));CHECK(costs==1 && wants==1 && drawn==1);CHECK(state.frames==1);
    return 0;
}
static int test_overlay_rejected(void) {
    setup(QA_OUT_OF_DATE,QA_OUT_OF_DATE,1);wanted=1;drawn_wait=777;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==QA_OUT_OF_DATE);
    CHECK(!forward_ok(QA_OUT_OF_DATE,drawn_wait,1));CHECK(costs==1 && wants==1 && drawn==1);CHECK(state.frames==0);
    return 0;
}
static int test_passthrough(void) {
    setup(VK_SUCCESS,VK_SUCCESS,1);chain.surface=2;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,0));CHECK(!state.frames && !costs);
    setup(VK_SUCCESS,VK_SUCCESS,1);original_info.swapchainCount=2;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,0));CHECK(!state.frames && !costs);
    setup(VK_SUCCESS,VK_SUCCESS,1);alive=0;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,0));CHECK(!state.frames && !costs);
    return 0;
}
static int test_no_draw(void) {
    setup(VK_SUCCESS,VK_SUCCESS,0);device.can_draw=0;chain.drawable=0;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,1));CHECK(state.frames==1 && state.reason==REASON_FORMAT && !costs);
    setup(VK_SUCCESS,VK_SUCCESS,0);lock_ok=0;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,1));CHECK(state.frames==1 && !costs);
    setup(VK_SUCCESS,VK_SUCCESS,0);wanted=1;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,1));CHECK(state.frames==1 && costs==1 && wants==1 && !drawn);
    return 0;
}
static int test_snapshot(void) {
    setup(VK_SUCCESS,VK_SUCCESS,1);mutate_chain=1;
    CHECK(hook_present((VkQueue)(uintptr_t)1,&original_info)==VK_SUCCESS);
    CHECK(!forward_ok(VK_SUCCESS,original_wait,1));
    CHECK(state.frames==1 && state.width==1920 && state.height==1080 && state.reason==REASON_NONE);
    return 0;
}
int main(int argc,char **argv) {
    if(argc!=2)return 2;
    if(!strcmp(argv[1],"accepted"))return test_accepted();
    if(!strcmp(argv[1],"rejected"))return test_rejected();
    if(!strcmp(argv[1],"per_result"))return test_per_result();
    if(!strcmp(argv[1],"overlay_accepted"))return test_overlay_accepted();
    if(!strcmp(argv[1],"overlay_rejected"))return test_overlay_rejected();
    if(!strcmp(argv[1],"passthrough"))return test_passthrough();
    if(!strcmp(argv[1],"no_draw"))return test_no_draw();
    if(!strcmp(argv[1],"snapshot"))return test_snapshot();
    return 2;
}
'''

class VulkanPresent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory(prefix="aster-vulkan-present-qa-")
        shared=(ROOT/"shared.c").read_text(encoding="utf-8")
        layer=(ROOT/"vulkan_layer.c").read_text(encoding="utf-8")
        assert shared.startswith("// Aster Vision,") and layer.startswith("// Aster Vision,")
        begin=layer.index("static int present_accepted(") if "static int present_accepted(" in layer else layer.index("static VkResult VKAPI hook_present(")
        end=layer.index("\nstatic VkResult VKAPI hook_create_chain(",begin)
        functions=shared[shared.index("void block_state("):shared.index("\nint64_t block_now(")]+"\n"+layer[begin:end]
        work=Path(cls.tmp.name); source=work/"test.c"; source.write_text(STUB+functions+TESTS,encoding="utf-8")
        cls.exe=work/("test.exe" if os.name=="nt" else "test")
        compiler=shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")
        if not compiler: raise RuntimeError("C11 compiler required; no synthetic PASS without compiling the actual hook")
        subprocess.run([compiler,"-std=c11","-Wall","-Wextra","-Werror", "-I",str(ROOT),str(source),"-o",str(cls.exe)],check=True,timeout=60)
    @classmethod
    def tearDownClass(cls): cls.tmp.cleanup()
    def run_case(self,name):
        run=subprocess.run([str(self.exe),name],capture_output=True,text=True,timeout=10)
        self.assertEqual(run.returncode,0,run.stdout+run.stderr)
    def test_accepted(self): self.run_case("accepted")
    def test_rejected(self): self.run_case("rejected")
    def test_per_swapchain_result(self): self.run_case("per_result")
    def test_overlay_accepted(self): self.run_case("overlay_accepted")
    def test_overlay_rejected(self): self.run_case("overlay_rejected")
    def test_passthrough(self): self.run_case("passthrough")
    def test_no_draw(self): self.run_case("no_draw")
    def test_snapshot(self): self.run_case("snapshot")

if __name__=="__main__": unittest.main()
