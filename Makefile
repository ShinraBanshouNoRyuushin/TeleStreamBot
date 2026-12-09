CXX_LINUX ?= g++
CXX_WIN   ?= x86_64-w64-mingw32-g++-posix
CXXFLAGS  ?= -std=c++20 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-cast-function-type

.PHONY: all linux windows test clean

all: linux windows

linux:
	$(CXX_LINUX) $(CXXFLAGS) -pthread src/main.cpp -ldl -o tsb_linux

windows:
	$(CXX_WIN) $(CXXFLAGS) -pthread -static -static-libgcc -static-libstdc++ src/main.cpp -lws2_32 -lpsapi -lshell32 -o tsb.exe

test:
	$(CXX_LINUX) $(CXXFLAGS) -pthread tests/test_tsb_cpp.cpp -ldl -o test_tsb_cpp
	./test_tsb_cpp

clean:
	rm -f tsb_linux tsb.exe test_tsb_cpp
