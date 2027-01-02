"""Run on Linux the ARM64 code that the compiler writes for macOS (seed/41-a64gen.kotoba), without the macOS runtime.

`compile --target aarch64-macos --output FILE` writes the raw code of the program and the place of each entry. elf() puts
it into a Linux program with the context the code expects (seed/SIR: x7 = context, fuel at +8, the code base at +384, the
vector tables at +312, +320 and +328) and the five vector helpers the test programs need (including in-place assoc at slot 26 / +208). The program prints the
result and the fuel that is left as two 64-bit words. A stop of the language is a brk (SIGTRAP) or udf (SIGILL). A program that needs
a helper that is not here exits with 99, which is a failure and not a stop.
"""
import struct
CODE,CTX=0x400000,0x10000000; TABLE,ITEMS,SIZE=CTX+32768,CTX+32768+(16<<20),64<<20
START=[  # mov x7,CTX; bl main; mov x1,CTX; str x0,[x1]; write(1,x1,16); exit(0)
    0xd2a20007,0x9400003f,0xd2a20001,0xf9000020,0xd2800020,0xd2800202,0xd2800808,0xd4000001,0xd2800000,0xd2800ba8,0xd4000001]
NONE,ALLOC,COUNT,AT,ASSOC,ASSOC_IN_PLACE=44,56,116,132,172,276  # byte offsets of the helpers below
HELPERS=[
    0xd2800c60,0xd2800ba8,0xd4000001,  # none: exit(99)
    # alloc(ctx,n): stop when n is negative or above 4095; new zeroed row {first item, count}; the handle counts from 1
    0xf13ffc3f,0x54000049,0xd4200000,0xf9409c09,0xf940012a,0xf940092b,0x9100054a,0xf940a00c,
    0x8b0a118c,0xa93f058b,0x8b01016b,0xf900012a,0xf900092b,0xaa0a03e0,0xd65f03c0,
    # count(ctx,v): the count of the row
    0xf940a009,0x8b011129,0xf85f8120,0xd65f03c0,
    # at(ctx,v,i): stop unless 0 <= i < count; the item
    0xf940a009,0x8b011129,0xa97f2d2a,0xeb0b005f,0x54000043,
    0xd4200000,0xf940a409,0x8b02014a,0xf86a7920,0xd65f03c0,
    # assoc(ctx,v,i,x): stop unless 0 <= i < count; a new row with a copy of the items and x at i
    0xf9409c09,0xf940a00c,0x8b01118d,0xa97f3dae,0xeb0f005f,0x54000043,0xd4200000,0xf940012a,0xf940092b,
    0x9100054a,0x8b0a118c,0xa93f3d8b,0x8b0f0170,0xf900012a,0xf9000930,0xf940a409,0x8b0e0d2e,0x8b0b0d2b,
    0xaa0a03e0,0xd10005ef,0xf86f79d0,0xeb0201ff,0x9a900070,0xf82f7970,0xb5ffff6f,0xd65f03c0,
    # assoc_in_place(ctx,v,i,x): stop unless 0 <= i < count; mutate items[first + i] = x in place and return v
    0xf940a009,0x8b011129,0xa97f2d2a,0xeb0b005f,0x54000043,0xd4200000,0xf940a409,0x8b02014a,
    0xf82a7923,0xaa0103e0,0xd65f03c0]
ROOM=512
def unpack(kseed):
    """The raw code and the byte offset of main in it (seed/50-out.kotoba describes the format)."""
    head,rest=kseed.split(b"\n\n",1); lines=head.decode().split("\n"); size=int(lines[0].split()[1])
    return rest[:size],next(int(l.split()[1]) for l in lines[1:] if l.split()[0]=="main")
def elf(code,entry,fuel):
    at,base=4096,CODE+4096+ROOM; words=START+HELPERS; words[1]=0x94000000|(ROOM+entry-4)//4
    text=struct.pack(f"<{len(words)}I",*words).ljust(ROOM,b"\0")+code
    slot=lambda offset:CODE+at+offset
    ctx=[0]*2008; ctx[:64]=[slot(NONE)]*64; ctx[1]=fuel
    ctx[21],ctx[22],ctx[23],ctx[25],ctx[26]=slot(COUNT),slot(AT),slot(ASSOC),slot(ALLOC),slot(ASSOC_IN_PLACE)
    ctx[36]=CTX+1024; ctx[39],ctx[40],ctx[41]=CTX+16008,TABLE,ITEMS; ctx[48]=base; ctx[51]=0; ctx[2002]=ITEMS
    data=struct.pack("<2008Q",*ctx)
    end=at+len(text)+(-len(text))%4096
    head=b"\x7fELF\2\1\1".ljust(16,b"\0")+struct.pack("<HHIQQQIHHHHHH",2,183,1,CODE+at,64,0,0,64,56,2,0,0,0)
    head+=struct.pack("<IIQQQQQQ",1,5,at,CODE+at,CODE+at,len(text),len(text),4096)
    head+=struct.pack("<IIQQQQQQ",1,6,end,CTX,CTX,len(data),SIZE,4096)
    return head.ljust(at,b"\0")+text.ljust(end-at,b"\0")+data
