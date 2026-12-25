# data.py BYTES: text.txt and sales.csv of about that size, always the same
import random,sys
random.seed(5)
W=[ "".join(random.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(random.randint(2,10))) for _ in range(20000)]
n=int(sys.argv[1]); 
with open("text.txt","w") as f:
    left=n
    while left>0:
        l=" ".join((lambda w: w.capitalize() if random.random()<.1 else w)(W[min(int(random.paretovariate(.7))-1,19999)]) for _ in range(random.randint(5,14)))+random.choice([".","!",""])+"\n"; f.write(l); left-=len(l)
with open("sales.csv","w") as f:
    f.write('date,"shop, city",item,amount\n'); left=n; i=0
    while left>0:
        l=f'2026-{i%12+1:02d}-{i%28+1:02d},"{random.choice(W)}, {random.choice(W)}",{random.choice(W)},{random.randint(-500,99999)/100:.2f}\n'; f.write(l); left-=len(l); i+=1
