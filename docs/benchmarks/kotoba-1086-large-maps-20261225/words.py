"""prints what words.kotoba must print, with a Python dict"""
from collections import Counter
S="babebibobudadedidodufafefifofugagegigogukakekikokulalelilolumamemimomunaneninonurarerirorusasesisosutatetitotuvavevivovuzazezizozujajejijojuhahehihohupapepipopuwawewiwowu"; assert len(S)==170
def word(k): n=k*7919%614125; return "".join(S[2*i:2*i+2] for i in (n%85,n//85%85,n//7225))
C=Counter(); x=1
for i in range(110000):
    r=(x>>33)%10000; C[word(i if i<10000 else r*r//10000)]+=1; x=(x*6364136223846793005+1442695040888963407)%2**64
h=0; top=None
for w in sorted(C): h=h*31+C[w]+1000*ord(w[4]); top=w if top is None or C[w]>C[top] else top
print(len(C),"words, checksum",str((h+2**63)%2**64-2**63)+", most frequent",top,C[top])
